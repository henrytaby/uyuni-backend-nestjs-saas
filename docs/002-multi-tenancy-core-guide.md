# Guia Completa: Multi-Tenancy Core (Spec 002)

> **Audiencia**: Nuevos developers y Product Owners que ingresan al equipo.
> **Objetivo**: Entender como funciona el aislamiento multi-tenant, donde buscar
> cuando algo falla, y donde implementar algo nuevo.

---

## Tabla de Contenidos

1. [Que es Multi-Tenancy y por que importa](#1-que-es-multi-tenancy-y-por-que-importa)
2. [Conceptos Clave](#2-conceptos-clave)
3. [Entidades del Modelo de Datos](#3-entidades-del-modelo-de-datos)
4. [Arquitectura de Aislamiento (La Pila de Defensa)](#4-arquitectura-de-aislamiento-la-pila-de-defensa)
5. [Flujo Completo de una Request Autenticada](#5-flujo-completo-de-una-request-autenticada)
6. [Capa 1: AsyncLocalStorage (ALS) - Propagacion de Contexto](#6-capa-1-asynclocalstorage-als---propagacion-de-contexto)
7. [Capa 2: TenantContextMiddleware - Poblado del Contexto](#7-capa-2-tenantcontextmiddleware---poblado-del-contexto)
8. [Capa 3: Guards - Validacion de Acceso](#8-capa-3-guards---validacion-de-acceso)
9. [Capa 4: Prisma Client Extension - Inyeccion Automatica de tenant_id](#9-capa-4-prisma-client-extension---inyeccion-automatica-de-tenant_id)
10. [Capa 5: PostgreSQL RLS - Defensa Secundaria](#10-capa-5-postgresql-rls---defensa-secundaria)
11. [Estructura de Archivos y Modulos](#11-estructura-de-archivos-y-modulos)
12. [API Endpoints - Contratos por Entidad](#12-api-endpoints---contratos-por-entidad)
13. [Como Anadir un Nuevo Modelo Tenant-Scoped](#13-como-anadir-un-nuevo-modelo-tenant-scoped)
14. [Troubleshooting - Donde Buscar Cuando Algo Falla](#14-troubleshooting---donde-buscar-cuando-algo-falla)
15. [Tests de Anti-Leakage](#15-tests-de-anti-leakage)
16. [Limitaciones Conocidas y Trabajo Futuro](#16-limitaciones-conocidas-y-trabajo-futuro)
17. [Glosario](#17-glosario)

---

## 1. Que es Multi-Tenancy y por que importa

En una aplicacion SaaS B2B, **multi-tenancy** significa que multiples organizaciones
("tenants") comparten la misma base de datos y aplicacion, pero **cada tenant solo
puede ver y modificar sus propios datos**.

**Analogia**: Imagina un edificio de oficinas. Todos los inquilinos comparten la
misma infraestructura (ascensores, seguridad), pero cada empresa tiene su propia
oficina con llave. Un inquilino no puede entrar a la oficina de otro.

**Por que es critico**: Si Tenant A (Clinica San Martin) puede ver los datos de
Tenant B (Hospital Central), estamos violando la privacidad de pacientes, la
regulacion de datos (HIPAA, GDPR), y la confianza del producto. Esto es un
**riesgo existencial** para un SaaS B2B.

```mermaid
graph TB
    subgraph "SaaS Multi-Tenant - Una App, Multiples Mundos"
        APP[Aplicacion Uyuni SaaS]
        
        subgraph DB["Base de Datos Compartida"]
            TA["Datos Tenant A<br/>Clinica San Martin"]
            TB["Datos Tenant B<br/>Hospital Central"]
            TC["Datos Tenant C<br/>Laboratorio Norte"]
        end
        
        APP --> DB
    end
    
    style TA fill:#4CAF50,color:#fff
    style TB fill:#2196F3,color:#fff
    style TC fill:#FF9800,color:#fff
```

---

## 2. Conceptos Clave

| Concepto | Que es | Ejemplo |
|----------|--------|---------|
| **Tenant** | Una organizacion/company en la plataforma | "Clinica San Martin" |
| **User** | Una persona global (identidad por email) | `dr.garcia@mail.com` |
| **TenantUser** | Membresia que vincula un User a un Tenant con un rol | Dr. Garcia es ADMIN en Clinica San Martin |
| **Plan** | Plan de suscripcion que define limites y modulos habilitados | Free (3 users), Pro (25 users), Premium (100 users) |
| **Platform Admin** | Super-usuario que administra toda la plataforma (no pertenece a un tenant especifico) | El equipo de operaciones Uyuni |
| **tenant_id** | Identificador unico del tenant inyectado automaticamente en todas las operaciones | UUID inyectado via Prisma Extension |
| **RLS** | Row-Level Security de PostgreSQL: filtro a nivel de base de datos | `WHERE tenant_id = current_setting('app.tenant_id')` |
| **ALS** | AsyncLocalStorage de Node.js: almacenamiento por-request que propaga el contexto sin parametros manuales | `TenantContextService.getTenantId()` |

### La Regla de Oro

> **Un usuario de Tenant A NUNCA puede ver, modificar o eliminar datos de Tenant B,
> incluso si manipula los parametros del request.**

Esto se logra con una **pila de defensa en capas** (defense in depth): si una capa
falla, la siguiente lo atrapa.

---

## 3. Entidades del Modelo de Datos

```mermaid
erDiagram
    Plan ||--o{ Tenant : "has many"
    Tenant ||--o{ TenantUser : "has many members"
    User ||--o{ TenantUser : "has many memberships"
    User ||--o{ User : "created_by/updated_by (audit)"

    Plan {
        uuid id PK
        string name UK
        int tier_level
        int max_users
        bigint storage_limit
        json module_access
        decimal price
        boolean is_active
    }

    Tenant {
        uuid id PK
        uuid plan_id FK
        string name
        string slug UK
        enum payment_state
        datetime subscription_start
        datetime subscription_end
        boolean is_active
    }

    User {
        uuid id PK
        string email UK
        string password_hash
        string first_name
        string last_name
        boolean is_platform_admin
        boolean is_verified
        int failed_login_attempts
        datetime locked_until
        boolean is_active
    }

    TenantUser {
        uuid id PK
        uuid tenant_id FK
        uuid user_id FK
        string role
        boolean is_active
        datetime joined_at
    }
```

### Clasificacion de Entidades por Alcance

| Entidad | Es Tenant-Scoped? | Tiene RLS? | Proteccion |
|---------|-------------------|------------|------------|
| **Plan** | No - es global de plataforma | No | PlatformAdminGuard (solo platform admin) |
| **Tenant** | No - ES la raiz del tenant | No | PlatformAdminGuard + chequeo de membresia en servicio |
| **User** | No - identidad global | No | PlatformAdminGuard + propio registro |
| **TenantUser** | **Si** - tiene `tenant_id` | **Si** | Prisma Extension + RLS + TenantGuard |

### El Triangulo de Membresia

```mermaid
graph LR
    U["User<br/>(Identidad Global)"]
    T["Tenant<br/>(Organizacion)"]
    TU["TenantUser<br/>(Membresia)"]
    
    U -->|"1:N"| TU
    T -->|"1:N"| TU
    TU -->|"role: ADMIN/EMPLEADO/AUDITOR"| T
    
    style TU fill:#FF9800,color:#fff
    style U fill:#4CAF50,color:#fff
    style T fill:#2196F3,color:#fff
```

**Punto clave**: Un User puede pertenecer a multiples Tenants a traves de
diferentes TenantUser. Cada membresia tiene su propio rol. El `tenant_id` activo
se determina por el JWT en uso (ver spec 003 - Authentication).

### Estado de Pago (PaymentState)

```mermaid
stateDiagram-v2
    [*] --> ACTIVO : Tenant creado
    ACTIVO --> MOROSO : Pago atrasado
    MOROSO --> SUSPENDIDO : Sostenido sin pago
    MOROSO --> ACTIVO : Pago recibido
    SUSPENDIDO --> ACTIVO : Pago recibido
```

---

## 4. Arquitectura de Aislamiento (La Pila de Defensa)

El aislamiento multi-tenant se implementa en **5 capas superpuestas**. Cada capa
es independiente y protege contra el fallo de las demas.

```mermaid
graph TB
    subgraph "PILA DE DEFENSA - Defense in Depth"
        direction TB
        L1["CAPA 1: AsyncLocalStorage<br/>Propaga tenantId/userId por-request<br/>sin parametros manuales"]
        L2["CAPA 2: TenantContextMiddleware<br/>Extrae contexto del JWT verificado<br/>(req.user, NUNCA headers crudos)"]
        L3["CAPA 3: Guards<br/>TenantGuard: valida membresia activa<br/>PlatformAdminGuard: RBAC de plataforma"]
        L4["CAPA 4: Prisma Client Extension<br/>Inyecta tenant_id en writes<br/>Filtra por tenant_id en reads<br/>Fail-closed: lanza 401 si no hay contexto"]
        L5["CAPA 5: PostgreSQL RLS<br/>Filtro a nivel de base de datos<br/>Usa session variables (SET LOCAL)<br/>FORCE ROW LEVEL SECURITY"]
    end
    
    L1 --> L2 --> L3 --> L4 --> L5
    
    style L1 fill:#E3F2FD,color:#1565C0
    style L2 fill:#E8F5E9,color:#2E7D32
    style L3 fill:#FFF3E0,color:#E65100
    style L4 fill:#FCE4EC,color:#C62828
    style L5 fill:#F3E5F5,color:#6A1B9A
```

### Que pasa si cada capa falla?

| Capa que falla | Que lo atrapa? | Ejemplo |
|----------------|----------------|---------|
| Middleware no popula contexto | TenantGuard lanza 401 | Request sin JWT |
| TenantGuard se salta (ruta @Public) | Prisma Extension lanza 401 en writes, RLS en reads | Endpoint publico intenta escribir tenant-scoped |
| Prisma Extension no filtra | RLS bloquea a nivel DB | Bug en la extension |
| RLS deshabilitado accidentalmente | Prisma Extension sigue filtrando | Migration que altera RLS |

---

## 5. Flujo Completo de una Request Autenticada

Este diagrama muestra exactamente que le pasa a un request desde que llega al
servidor hasta que retorna la respuesta.

```mermaid
sequenceDiagram
    participant Client as Cliente
    participant Nest as NestJS Server
    participant MW as TenantContextMiddleware
    participant ALS as AsyncLocalStorage
    participant Guard as Guards (JwtAuth + Tenant + Perms)
    participant Ctrl as Controller
    participant Svc as Service
    participant Ext as Prisma Extension
    participant Tx as $transaction + SET LOCAL
    participant DB as PostgreSQL (RLS)

    Client->>Nest: HTTP Request + JWT
    Nest->>MW: Middleware (PRIMERO - antes de guards)
    MW->>MW: Lee req.user (JWT ya verificado por Passport)
    MW->>ALS: als.run({ tenantId, userId, isPlatformAdmin, requestId })
    Note over ALS: Contexto disponible para TODA la request
    
    MW->>Guard: next() - pasa al pipeline de guards
    Guard->>Guard: ThrottlerGuard (rate limit per-IP)
    Guard->>Guard: JwtAuthGuard (verifica JWT valido)
    Guard->>ALS: TenantGuard lee tenantId, userId
    Guard->>Guard: Verifica membresia activa (TenantUser) con cache
    Guard->>Guard: PermissionsGuard (RBAC, spec 004)
    Guard->>Guard: PlatformAdminGuard (si endpoint lo requiere)
    
    Guard->>Ctrl: canActivate = true
    Ctrl->>Svc: Llama al servicio
    Svc->>Ext: prisma.tenantUser.findMany({ where: {...} })
    
    Note over Ext: LA EXTENSION INTERCEPTA AUTOMATICAMENTE
    Ext->>ALS: Lee tenantId del contexto
    Ext->>Ext: Injecta where.tenantId = ctx.tenantId
    Ext->>Ext: Si es read + no admin: where.isActive = true
    Ext->>Ext: Si es findUnique -> convierte a findFirst
    
    Ext->>Tx: $transaction (interactive)
    Tx->>DB: SET LOCAL app.tenant_id = 'uuid'
    Tx->>DB: SET LOCAL app.is_platform_admin = 'true' (si aplica)
    Tx->>DB: Query con filtro WHERE tenant_id = 'uuid'
    DB->>DB: RLS Policy verifica session variable
    DB->>Tx: Resultado (solo datos del tenant)
    Tx->>Ext: Resultado filtrado
    Ext->>Svc: Datos del tenant
    Svc->>Ctrl: Procesa y retorna
    Ctrl->>Client: Response 200 + datos
```

### Orden de Ejecucion Critico

```
Request HTTP
  |
  v
[TenantContextMiddleware]  <-- PRIMERO (puebla ALS)
  |
  v
[ThrottlerGuard]           <-- Rate limit
  |
  v
[JwtAuthGuard]             <-- Verifica JWT criptograficamente
  |
  v
[TenantGuard]              <-- Verifica tenantId + membresia
  |
  v
[PermissionsGuard]         <-- RBAC (spec 004)
  |
  v
[PlatformAdminGuard]       <-- RBAC de plataforma
  |
  v
[Controller -> Service -> Prisma Extension -> RLS]
```

> **Por que el Middleware va antes de los Guards?**
> Porque NestJS ejecuta Middleware ANTES que Guards. TenantGuard necesita que el
> contexto (tenantId, userId) ya este disponible en ALS. Si fuera un Interceptor
> (que corre DESPUES de guards), TenantGuard no tendria acceso al contexto.

---

## 6. Capa 1: AsyncLocalStorage (ALS) - Propagacion de Contexto

### Que es AsyncLocalStorage?

Es una API nativa de Node.js (`async_hooks`) que permite almacenar datos
**por-request** de forma que cualquier funcion en el call stack puede acceder
sin pasar parametros manualmente.

**Analogia**: Es como un "buzon invisible" que sigue a cada request. Cualquier
parte del codigo puede leer el buzon, pero los datos de un request nunca se
mezclan con los de otro request, incluso si se ejecutan concurrentemente.

```mermaid
graph TB
    subgraph "Request A (Tenant A)"
        RA_MW[Middleware] -->|als.run ctxA| RA_SVC[Service A]
        RA_SVC --> RA_EXT[Extension lee ctxA.tenantId]
    end
    
    subgraph "Request B (Tenant B) - Concurrente"
        RB_MW[Middleware] -->|als.run ctxB| RB_SVC[Service B]
        RB_SVC --> RB_EXT[Extension lee ctxB.tenantId]
    end
    
    RA_EXT -.->|Aislados - sin contaminacion cruzada| RB_EXT
    
    style RA_MW fill:#E3F2FD
    style RB_MW fill:#FFF3E0
    style RA_EXT fill:#4CAF50,color:#fff
    style RB_EXT fill:#FF9800,color:#fff
```

### Archivo: `src/common/interceptors/request-context.interceptor.ts`

Este archivo es el **dueno del ALS instance**. Exporta `requestContextStorage`
que es compartido por toda la aplicacion.

```typescript
// La unica instancia de ALS en toda la app
export const requestContextStorage = new AsyncLocalStorage<RequestContext>();

// Shape del contexto que viaja con cada request
export interface RequestContext {
  requestId?: string;
  ip?: string;
  tenantId: string | null;
  userId: string | null;
  isPlatformAdmin?: boolean;
}
```

### Archivo: `src/common/context/tenant-context.ts`

`TenantContextService` es el **service wrapper** que lee el ALS de forma segura.
Todas las capas usan este service para obtener el contexto.

```typescript
// Como se usa en cualquier parte del codigo:
const tenantId = this.tenantContext.getTenantId();  // string | null
const userId = this.tenantContext.getUserId();       // string | null
const isAdmin = this.tenantContext.getIsPlatformAdmin(); // boolean
const scope = this.tenantContext.getScopeFilter();   // 'ANY' | 'OWN' | undefined
```

### Archivo: `src/common/context/tenant-context.module.ts`

Modulo global que provee `TenantContextService` y la estrategia de extraccion
de contexto (`TENANT_CONTEXT_SOURCE`). Todos los demas modulos lo importan
automaticamente por ser `@Global()`.

---

## 7. Capa 2: TenantContextMiddleware - Poblado del Contexto

### Archivo: `src/common/context/tenant-context.middleware.ts`

El middleware es el **punto de entrada del contexto**. Se ejecuta PRIMERO
(antes que cualquier guard) y pobla el ALS con los datos del request.

```typescript
@Injectable()
export class TenantContextMiddleware implements NestMiddleware {
  use(req, res, next) {
    const ctx = this.source(req);  // Extrae de req.user (JWT verificado)
    const store = {
      requestId: req.id ?? '',
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      isPlatformAdmin: ctx.isPlatformAdmin,
    };
    requestContextStorage.run(store, () => next());  // Pone el ALS
  }
}
```

### Archivo: `src/common/context/tenant-context-source.ts`

Define **de donde** se extrae la identidad del tenant. En produccion, lee
exclusivamente de `req.user` (el JWT ya verificado por Passport).

```typescript
// Produccion: lee del JWT verificado (req.user)
export const defaultTenantContextSource: TenantContextSource = (req) => ({
  get tenantId() {
    return req.user?.tenantId || req.user?.tenant_id || null;
  },
  get userId() {
    return req.user?.userId || req.user?.sub || null;
  },
  get isPlatformAdmin() {
    return req.user?.isPlatformAdmin === true || req.user?.is_platform_admin === true;
  },
});
```

> **Anti-spoofing**: El middleware NUNCA lee de headers, query params o body.
> Solo lee de `req.user` que ya fue verificado criptograficamente por Passport.
> En tests, se overridea con headers `x-test-*` (solo en NODE_ENV !== production).

### Registro en AppModule

```typescript
// src/app.module.ts
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(TenantContextMiddleware).forRoutes('*');  // Todas las rutas
  }
}
```

---

## 8. Capa 3: Guards - Validacion de Acceso

Los guards se ejecutan DESPUES del middleware (ya tienen contexto en ALS) y
ANTES del controller. Verifican que el request tiene permisos para continuar.

### 8.1 TenantGuard

**Archivo**: `src/common/guards/tenant.guard.ts`

Verifica que:
1. Existe `tenantId` en el contexto (si no -> 401)
2. Si es platform admin -> pasa directo
3. Si no, verifica que existe una membresia **activa** (`TenantUser.isActive = true`)
4. Cachea la verificacion por 60 segundos para evitar DB hit por request

```mermaid
flowchart TD
    START[Request llega al Guard] --> IS_PUBLIC{Es @Public?}
    IS_PUBLIC -->|Si| PASS[Pasa]
    IS_PUBLIC -->|No| BYPASS_TENANT{Es @BypassTenant?}
    BYPASS_TENANT -->|Si| PASS
    BYPASS_TENANT -->|No| HAS_TENANT{tenantId en contexto?}
    HAS_TENANT -->|No| UNAUTHORIZED[401 Unauthorized]
    HAS_TENANT -->|Si| IS_ADMIN{isPlatformAdmin?}
    IS_ADMIN -->|Si| PASS
    IS_ADMIN -->|No| HAS_USER{userId en contexto?}
    HAS_USER -->|No| FORBIDDEN[403 Forbidden]
    HAS_USER -->|Si| CACHE{Cache valido?}
    CACHE -->|Hit valido + isValid| PASS
    CACHE -->|Hit valido + !isValid| FORBIDDEN2[403 Not a member]
    CACHE -->|Miss / expirado| DB[Consulta TenantUser<br/>WHERE userId + tenantId + isActive]
    DB -->|Membresia activa| CACHE_SET[Cachea isValid=true] --> PASS
    DB -->|Sin membresia| CACHE_SET2[Cachea isValid=false] --> FORBIDDEN3[403 Not a member]
    
    style UNAUTHORIZED fill:#F44336,color:#fff
    style FORBIDDEN fill:#F44336,color:#fff
    style FORBIDDEN2 fill:#F44336,color:#fff
    style FORBIDDEN3 fill:#F44336,color:#fff
    style PASS fill:#4CAF50,color:#fff
```

### 8.2 PlatformAdminGuard

**Archivo**: `src/common/guards/platform-admin.guard.ts`

Verifica que el usuario es platform admin para endpoints CUD de entidades
globales (Plan, Tenant, User). Se aplica con el decorator `@RequirePlatformAdmin()`.

### 8.3 Decorators Disponibles

| Decorator | Archivo | Efecto |
|-----------|---------|--------|
| `@Public()` | `src/common/decorators/public.decorator.ts` | Salta JwtAuthGuard + TenantGuard. Para endpoints publicos (health, login). |
| `@BypassTenant()` | `src/common/decorators/bypass-tenant.decorator.ts` | Salta solo TenantGuard. JWT sigue requerido. Para endpoints que necesitan auth pero no tenant context (e.g., `GET /users/me/tenants`). |
| `@RequirePlatformAdmin()` | `src/common/decorators/require-platform-admin.decorator.ts` | Requiere `isPlatformAdmin = true`. Para CUD de Plan, Tenant, User. |
| `@RequirePermissions()` | `src/common/decorators/require-permissions.decorator.ts` | RBAC granular (spec 004). Ej: `@RequirePermissions({ module: 'tenancy', action: 'CREATE' })` |

### Orden de Guards en AppModule

```typescript
providers: [
  { provide: APP_GUARD, useClass: ThrottlerGuard },      // 1. Rate limit
  { provide: APP_GUARD, useClass: JwtAuthGuard },        // 2. JWT valido
  { provide: APP_GUARD, useClass: TenantGuard },          // 3. Tenant context + membresia
  { provide: APP_GUARD, useClass: PermissionsGuard },     // 4. RBAC granular
  { provide: APP_GUARD, useClass: PlatformAdminGuard },   // 5. Platform admin check
]
```

> **El orden es critico**: JwtAuthGuard verifica el JWT ANTES de que
> TenantGuard intente leer el contexto. Si JwtAuthGuard falla, el request
> nunca llega a TenantGuard.

---

## 9. Capa 4: Prisma Client Extension - Inyeccion Automatica de tenant_id

**Archivo**: `src/infrastructure/prisma/extensions/tenant-scoped.extension.ts`

Esta es la capa mas importante para los developers: **hace que el tenant_id
se inyecte automaticamente en TODAS las operaciones de base de datos** para
modelos tenant-scoped. Ningun developer necesita escribir manualmente
`where: { tenantId: ctx.tenantId }` en su servicio.

### Como Funciona

```mermaid
flowchart TD
    SVC["Service llama:<br/>prisma.tenantUser.findMany({ where: { role: 'ADMIN' } })"]
    --> EXT{"Es modelo tenant-scoped?"}
    
    EXT -->|No| DIRECT["Pasa directo a DB<br/>(sin modificacion)"]
    EXT -->|Si| CTX["Lee contexto ALS:<br/>tenantId, userId, isPlatformAdmin, scopeFilter"]
    
    CTX --> TYPE{"Read o Write?"}
    
    TYPE -->|"Write (create/update/delete)"| WRITE_CHECK{"tenantId presente?"}
    WRITE_CHECK -->|No + !admin| WRITE_DENY["401 Unauthorized<br/>(fail-closed)"]
    WRITE_CHECK -->|Si| INJECT_WRITE["Inyecta automaticamente:<br/>data.tenantId = ctx.tenantId<br/>data.createdById = ctx.userId<br/>where.tenantId = ctx.tenantId"]
    
    TYPE -->|"Read (findMany/findFirst/count)"| READ_CHECK{"tenantId presente?"}
    READ_CHECK -->|No + !admin| READ_DENY["401 Unauthorized<br/>(fail-closed)"]
    READ_CHECK -->|Si + isPlatformAdmin| ADMIN_BYPASS["No filtra por tenantId<br/>(admin ve todo)"]
    READ_CHECK -->|Si + !admin| INJECT_READ["Inyecta automaticamente:<br/>where.tenantId = ctx.tenantId<br/>where.isActive = true (si no includeDeleted)"]
    
    INJECT_WRITE --> TX
    INJECT_READ --> TX
    ADMIN_BYPASS --> TX
    
    TX["$transaction + SET LOCAL<br/>SET app.tenant_id = 'uuid'<br/>SET app.is_platform_admin = 'true'<br/>(si aplica)"]
    --> DB["PostgreSQL con RLS"]
    
    style WRITE_DENY fill:#F44336,color:#fff
    style READ_DENY fill:#F44336,color:#fff
    style INJECT_WRITE fill:#4CAF50,color:#fff
    style INJECT_READ fill:#4CAF50,color:#fff
    style ADMIN_BYPASS fill:#FF9800,color:#fff
```

### Que Hace la Extension por Operacion

| Operacion | Que inyecta automaticamente | Ejemplo |
|-----------|----------------------------|---------|
| `create` | `data.tenantId`, `data.createdById` | Nuevo TenantUser automaticamente asociado al tenant del request |
| `createMany` | `tenantId` + `createdById` en cada item | Batch create de miembros |
| `update` / `updateMany` | `where.tenantId`, `data.updatedById` | Solo actualiza registros del propio tenant |
| `upsert` | `where.tenantId`, `create.tenantId`, `create.createdById`, `update.updatedById` | Create-or-update seguro |
| `delete` / `deleteMany` | **Soft-delete**: convierte a `update({ isActive: false, deletedById })` | Nunca se borra fisicamente |
| `findMany` / `findFirst` / `count` | `where.tenantId`, `where.isActive = true` | Solo ve registros activos de su tenant |
| `findUnique` | **No soportado**: convierte a `findFirst` con `where.tenantId` | Prisma rechaza keys extra en findUnique |

### Fail-Closed (Critico para Seguridad)

Si no hay `tenantId` en el contexto y el usuario no es platform admin:

- **Writes**: Lanza `UnauthorizedException` (401) - no se puede escribir sin tenant
- **Reads**: Lanza `UnauthorizedException` (401) - no se puede leer sin tenant

Esto es **fail-closed**: ante la duda, se niega el acceso. Lo contrario (fail-open)
seria un agujero de seguridad.

### Re-Entry Guard

La extension usa un segundo ALS (`insideTenantTx`) para detectar cuando ya
esta dentro de una transaccion interactiva y evitar transacciones anidadas
o doble `SET LOCAL`.

### Modelo de Datos Tenant-Scoped

**Archivo**: `src/infrastructure/prisma/extensions/tenant-scoped-models.ts`

Los modelos tenant-scoped se registran via un injection token (Open/Closed Principle).
Los nuevos modulos registran sus modelos sin modificar la extension.

```typescript
// Default: solo TenantUser es tenant-scoped en spec 002
export const DEFAULT_TENANT_SCOPED_MODELS: ReadonlySet<string> = new Set([
  'TenantUser',
]);

// Un nuevo modulo (e.g., CRM) agrega sus modelos asi:
{ provide: TENANT_SCOPED_MODELS, useValue: new Set(['TenantUser', 'Contact', 'Deal']) }
```

### Helper: runInTenantTx

Para operaciones que necesitan transacciones manuales (como el limit-check en
`TenantUsersService.create`), existe el helper `runInTenantTx` que garantiza
que `SET LOCAL` se emite correctamente:

```typescript
import { runInTenantTx } from '@infrastructure/prisma/extensions/tenant-scoped.extension';

await runInTenantTx(this.prisma, { tenantId, isPlatformAdmin }, async (tx) => {
  // Dentro de aqui, RLS esta activo y el contexto es correcto
  const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, include: { plan: true } });
  // ...
});
```

### Extensiones Aplicadas en PrismaService

```typescript
// src/infrastructure/prisma/prisma.service.ts
return this.$extends(tenantScopedExtension(tenantContextService, models))  // Spec 002
  .$extends(auditColumnsExtension(tenantContextService, models))          // Spec 005
  .$extends(cdcExtension(tenantContextService, models))                    // Spec 005
  .$extends(appendOnlyExtension()) as this;                                // Spec 005
```

Las extensiones se encadenan: cada una intercepta y modifica las operaciones
de Prisma de forma independiente.

---

## 10. Capa 5: PostgreSQL RLS - Defensa Secundaria

### Que es Row-Level Security?

Es un mecanismo nativo de PostgreSQL que restringe que filas puede ver o modificar
un rol de base de datos. Se define a nivel de **tabla** y se evalua
**en cada query**, independientemente de la aplicacion.

### Politica RLS en TenantUser

```sql
-- Aplicado en migracion: 20260709124659_tenant_core/migration.sql
ALTER TABLE "tenant_users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_users" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_policy ON "tenant_users"
  USING (current_setting('app.is_platform_admin', true) = 'true'
         OR tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true'
         OR tenant_id = current_setting('app.tenant_id', true)::uuid);
```

### Como Funciona

```mermaid
graph LR
    subgraph "PostgreSQL Session"
        SV["Session Variables<br/>app.tenant_id = 'uuid-tenant-a'<br/>app.is_platform_admin = 'false'"]
    end
    
    subgraph "tenant_users Table"
        R1["Row: tenant_id = uuid-tenant-a<br/>VISIBLE"]
        R2["Row: tenant_id = uuid-tenant-b<br/>INVISIBLE (RLS bloquea)"]
        R3["Row: tenant_id = uuid-tenant-c<br/>INVISIBLE (RLS bloquea)"]
    end
    
    SV -->|Policy evalua| R1
    SV -->|"tenant_id != app.tenant_id"| R2
    SV -->|"tenant_id != app.tenant_id"| R3
    
    style R1 fill:#4CAF50,color:#fff
    style R2 fill:#F44336,color:#fff
    style R3 fill:#F44336,color:#fff
```

### Por que SET LOCAL dentro de $transaction?

Prisma usa connection pooling: multiples requests comparten conexiones. Si
hacemos `SET app.tenant_id = 'x'` en una conexion y luego la query en otra
conexion, el RLS no funciona.

**Solucion**: Usar `SET LOCAL` dentro de un `$transaction` interactivo.
`SET LOCAL` solo afecta la transaccion actual y se resetea automaticamente
al terminar.

```mermaid
sequenceDiagram
    participant App as Aplicacion
    participant Pool as Connection Pool
    participant C1 as Conexion 1
    participant C2 as Conexion 2
    participant DB as PostgreSQL

    Note over App: SIN $transaction (PELIGROSO)
    App->>Pool: SET app.tenant_id = 'a'
    Pool->>C1: Ejecuta SET en Conexion 1
    App->>Pool: SELECT * FROM tenant_users
    Pool->>C2: Ejecuta SELECT en Conexion 2 (diferente!)
    C2->>DB: app.tenant_id = NULL -> RLS bloquea todo o filtra mal
    
    Note over App: CON $transaction (SEGURO)
    App->>Pool: $transaction.begin()
    Pool->>C1: Reserva Conexion 1
    App->>C1: SET LOCAL app.tenant_id = 'a'
    App->>C1: SELECT * FROM tenant_users
    C1->>DB: Misma conexion -> RLS funciona correctamente
    App->>C1: $transaction.commit()
    Note over C1: SET LOCAL se resetea automaticamente
```

### FORCE ROW LEVEL SECURITY

La migracion incluye `FORCE ROW LEVEL SECURITY`, lo que significa que incluso
el dueno de la tabla (postgres) debe satisfacer la politica RLS. Solo los
superusers bypassan automaticamente. Esto protege contra conexiones
accidentales como table owner.

---

## 11. Estructura de Archivos y Modulos

### Mapa Completo del Codigo Multi-Tenancy

```
src/
├── app.module.ts                              # Registro de guards, middleware, modulos
│
├── common/
│   ├── context/
│   │   ├── tenant-context.ts                  # TenantContextService (lee ALS)
│   │   ├── tenant-context.middleware.ts       # Middleware que pobla ALS
│   │   ├── tenant-context.module.ts           # Module global (provee service + source)
│   │   └── tenant-context-source.ts           # Estrategia de extraccion (de req.user)
│   │
│   ├── decorators/
│   │   ├── public.decorator.ts                # @Public() - salta JWT + Tenant guard
│   │   ├── bypass-tenant.decorator.ts         # @BypassTenant() - salta solo Tenant guard
│   │   ├── require-platform-admin.decorator.ts # @RequirePlatformAdmin()
│   │   └── require-permissions.decorator.ts   # @RequirePermissions() (spec 004)
│   │
│   ├── guards/
│   │   ├── jwt-auth.guard.ts                   # Verifica JWT valido (spec 003)
│   │   ├── tenant.guard.ts                     # Verifica tenantId + membresia
│   │   ├── platform-admin.guard.ts             # Verifica isPlatformAdmin
│   │   └── permissions.guard.ts                # RBAC granular (spec 004)
│   │
│   ├── interceptors/
│   │   ├── request-context.interceptor.ts      # Dueno del ALS instance (requestContextStorage)
│   │   ├── ownership-scope.interceptor.ts      # scopeFilter ANY/OWN (spec 004)
│   │   ├── access-log.interceptor.ts           # Audit de accesos (spec 005)
│   │   └── superadmin-audit.interceptor.ts     # Audit de bypass admin (spec 005)
│   │
│   └── utils/
│       └── soft-delete.ts                      # Convierte delete -> update isActive=false
│
├── infrastructure/
│   └── prisma/
│       ├── prisma.service.ts                   # PrismaClient + extensiones encadenadas
│       ├── prisma.module.ts                    # Module global (provee PrismaService + models)
│       └── extensions/
│           ├── tenant-scoped.extension.ts       # Auto-inject tenant_id (SPEC 002)
│           ├── tenant-scoped-models.ts          # Injection token + default models
│           ├── audit-columns.extension.ts        # Audit columns auto (SPEC 005)
│           ├── cdc.extension.ts                  # Change Data Capture (SPEC 005)
│           └── append-only.extension.ts          # Append-only tables (SPEC 005)
│
└── modules/
    └── tenancy/
        ├── tenancy.module.ts                    # Importa PrismaModule + TenantContextModule
        ├── controllers/
        │   ├── plans.controller.ts              # CRUD Plan (platform admin)
        │   ├── tenants.controller.ts            # CRUD Tenant (platform admin + @BypassTenant)
        │   ├── users.controller.ts              # CRUD User + GET /me/tenants (@BypassTenant)
        │   └── tenant-users.controller.ts       # CRUD TenantUser (tenant-scoped, @RequirePermissions)
        ├── services/
        │   ├── plans.service.ts                  # Logica de negocio Plan
        │   ├── tenants.service.ts                # Logica de negocio Tenant
        │   ├── users.service.ts                  # Logica de negocio User
        │   └── tenant-users.service.ts           # Logica de negocio TenantUser + maxUsers check
        └── dto/
            ├── plan.dto.ts                       # Create/Update/Response Plan + DataTableRequestDto
            ├── tenant.dto.ts                     # Create/Update/Query Tenant
            ├── user.dto.ts                       # Create/Update/Query User
            ├── tenant-user.dto.ts                # Create/Update/Query TenantUser
            ├── constants.ts                      # MODULE_ACCESS, TENANT_ROLES
            └── validators.ts                     # Custom validators

prisma/
├── schema.prisma                                # Plan, Tenant, User, TenantUser + modelos spec 003+
├── seed.ts                                      # Seed de datos iniciales
├── seed-rbac.ts                                 # Seed de roles/permisos (spec 004)
└── migrations/
    ├── 20260708180000_init/                     # Schema inicial (spec 001)
    ├── 20260709124659_tenant_core/              # Spec 002: Plan, Tenant, User, TenantUser + RLS
    ├── 20260723015016_auth/                     # Spec 003: RefreshToken
    └── 20260723194122_rbac/                     # Spec 004: Role, Permission, RoleAssignment

test/e2e/
├── tenancy-anti-leakage.e2e-spec.ts             # TEST CRITICO: cross-tenant access imposible
├── tenancy-crud.e2e-spec.ts                    # CRUD + platform admin guard
├── tenancy-guard-coverage.e2e-spec.ts          # 100% endpoints protegidos
├── tenancy-membership-revocation.e2e-spec.ts   # Membresia revocada -> acceso denegado
├── context-propagation.e2e-spec.ts              # ALS propaga correctamente
├── rls-secondary-defense.e2e-spec.ts           # RLS funciona sin extension
├── test-container.helper.ts                    # Testcontainers (PostgreSQL real)
└── test-tenant-context-source.ts               # Override de contexto para tests
```

### Dependencias entre Modulos

```mermaid
graph TB
    AM[AppModule]
    PM[PrismaModule<br/>@Global]
    TCM[TenantContextModule<br/>@Global]
    TM[TenancyModule]
    AM2[AuthModule<br/>spec 003]
    RM[RbacModule<br/>spec 004]
    AuM[AuditModule<br/>spec 005]
    
    AM --> PM
    AM --> TCM
    AM --> TM
    AM --> AM2
    AM --> RM
    AM --> AuM
    
    PM --> TCM
    TM --> PM
    TM --> TCM
    
    style TCM fill:#E3F2FD,color:#1565C0
    style PM fill:#FFF3E0,color:#E65100
    style TM fill:#E8F5E9,color:#2E7D32
```

---

## 12. API Endpoints - Contratos por Entidad

### Resumen de Rutas

| Metodo | Ruta | Auth | RBAC | Scope |
|--------|------|------|------|-------|
| POST | `/tenancy/plans` | JWT | @RequirePlatformAdmin | Global |
| GET | `/tenancy/plans` | JWT | @RequirePlatformAdmin | Global |
| GET | `/tenancy/plans/:id` | JWT | @RequirePlatformAdmin | Global |
| PATCH | `/tenancy/plans/:id` | JWT | @RequirePlatformAdmin | Global |
| DELETE | `/tenancy/plans/:id` | JWT | @RequirePlatformAdmin | Global |
| POST | `/tenancy/tenants` | JWT | @RequirePlatformAdmin | Global |
| GET | `/tenancy/tenants` | JWT | @RequirePlatformAdmin | Global |
| GET | `/tenancy/tenants/:id` | JWT | TenantGuard bypass* | Per-tenant |
| PATCH | `/tenancy/tenants/:id` | JWT | @RequirePlatformAdmin | Global |
| DELETE | `/tenancy/tenants/:id` | JWT | @RequirePlatformAdmin | Global |
| POST | `/tenancy/users` | JWT | @RequirePlatformAdmin | Global |
| GET | `/tenancy/users` | JWT | @RequirePlatformAdmin | Global |
| GET | `/tenancy/users/me/tenants` | JWT | @BypassTenant | Global |
| GET | `/tenancy/users/:id` | JWT | - | Global |
| PATCH | `/tenancy/users/:id` | JWT | @RequirePlatformAdmin | Global |
| DELETE | `/tenancy/users/:id` | JWT | @RequirePlatformAdmin | Global |
| POST | `/tenancy/tenant-users` | JWT | @RequirePermissions(CREATE) | Tenant-scoped |
| GET | `/tenancy/tenant-users` | JWT | @RequirePermissions(READ) | Tenant-scoped |
| GET | `/tenancy/tenant-users/:id` | JWT | @RequirePermissions(READ) | Tenant-scoped |
| PATCH | `/tenancy/tenant-users/:id` | JWT | @RequirePermissions(UPDATE) | Tenant-scoped |
| DELETE | `/tenancy/tenant-users/:id` | JWT | @RequirePermissions(DELETE) | Tenant-scoped |

> *`GET /tenancy/tenants/:id`: Platform admin puede ver cualquier tenant;
> un miembro solo puede ver su propio tenant (404 si intenta otro).

### Formato de Respuesta Estandar

**Listas** (paginadas):
```json
{
  "data": [...],
  "total": 42
}
```

**Errores**:
```json
{ "statusCode": 404, "message": "Tenant not found", "error": "Not Found" }
```

### Parametros de Query Comunes (DataTableRequestDto)

| Param | Tipo | Default | Descripcion |
|-------|------|---------|-------------|
| `page` | number | 1 | Pagina |
| `pageSize` | number | 25 | Items por pagina (max 100) |
| `searchTerm` | string | null | Busqueda ILIKE |
| `isActive` | boolean | true | Filtrar por estado activo |

### Enforce de maxUsers en Creacion de Membresia

Cuando se crea un `TenantUser`, el servicio verifica atomicamente que el
Plan del Tenant no exceda `maxUsers`:

```typescript
// tenant-users.service.ts
const activeUsersCount = await tx.$queryRaw`
  SELECT count(*)::int as count 
  FROM "TenantUser" 
  WHERE tenant_id = ${tenantId}::uuid AND is_active = true 
  FOR UPDATE
`;
if (activeUsersCount >= tenant.plan.maxUsers) {
  throw new ForbiddenException('Plan limit exceeded. Please upgrade your plan.');
}
```

---

## 13. Como Anadir un Nuevo Modelo Tenant-Scoped

Si necesitas crear un nuevo modelo que pertenezca a un tenant (e.g., `Contact`
para el modulo CRM), sigue estos pasos:

### Paso 1: Anadir el modelo en `schema.prisma`

```prisma
model Contact {
  id        String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  tenantId  String   @map("tenant_id") @db.Uuid
  name      String
  email     String?
  isActive  Boolean  @default(true) @map("is_active")
  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")
  createdById String? @map("created_by_id") @db.Uuid
  updatedById String? @map("updated_by_id") @db.Uuid
  deletedById String? @map("deleted_by_id") @db.Uuid

  tenant    Tenant   @relation(fields: [tenantId], references: [id])
  createdBy User?    @relation("ContactCreatedBy", fields: [createdById], references: [id])
  updatedBy User?    @relation("ContactUpdatedBy", fields: [updatedById], references: [id])
  deletedBy User?    @relation("ContactDeletedBy", fields: [deletedById], references: [id])

  @@index([tenantId])
  @@map("contacts")
}
```

### Paso 2: Crear la migracion con RLS

```bash
npx prisma migrate dev --create-only --name add_contacts
```

Editar el SQL generado y agregar al final:

```sql
ALTER TABLE "contacts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contacts" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_policy ON "contacts"
  USING (current_setting('app.is_platform_admin', true) = 'true'
         OR tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true'
         OR tenant_id = current_setting('app.tenant_id', true)::uuid);
```

```bash
npx prisma migrate dev
```

### Paso 3: Registrar el modelo como tenant-scoped

En el modulo que provee `TENANT_SCOPED_MODELS` (ej: `CrmModule`):

```typescript
import { TENANT_SCOPED_MODELS } from '@infrastructure/prisma/extensions/tenant-scoped-models';

@Module({
  providers: [
    {
      provide: TENANT_SCOPED_MODELS,
      useFactory: (existingModels: ReadonlySet<string>) => {
        return new Set([...existingModels, 'Contact', 'Deal']);
      },
      inject: [TENANT_SCOPED_MODELS],  // Override con los existentes + nuevos
    },
  ],
})
export class CrmModule {}
```

### Paso 4: Crear Controller + Service + DTOs

Seguir el patron de `TenantUsersController` / `TenantUsersService`:

- Controller: usar `@RequirePermissions({ module: 'crm', action: ... })`
- Service: usar `PrismaService` directamente (la extension inyecta `tenantId` automaticamente)
- DTOs: heredar de `DataTableRequestDto` para paginacion

### Paso 5: No olvidar

- Anadir la relacion inversa en `Tenant` y `User` en `schema.prisma`
- Crear test de anti-leakage para el nuevo modelo
- Documentar el contract API en `specs/`

### Checklist Rapido

```mermaid
graph LR
    A["1. schema.prisma<br/>+ tenantId FK"] --> B["2. Migration SQL<br/>+ RLS policy"]
    B --> C["3. Registrar en<br/>TENANT_SCOPED_MODELS"]
    C --> D["4. Controller + Service<br/>+ DTOs"]
    D --> E["5. Test de<br/>anti-leakage"]
    
    style A fill:#E3F2FD
    style B fill:#FFF3E0
    style C fill:#E8F5E9
    style D fill:#F3E5F5
    style E fill:#FCE4EC
```

---

## 14. Troubleshooting - Donde Buscar Cuando Algo Falla

### Guia de Diagnostico Rapido

```mermaid
flowchart TD
    BUG[Algo falla] --> TYPE{Que tipo de error?}
    
    TYPE -->|401 Unauthorized| AUTH["Sin contexto tenant<br/>1. JWT valido?<br/>2. Middleware corre antes del guard?<br/>3. req.user tiene tenantId?<br/>4. Prisma Extension sin tenantId?"]
    
    TYPE -->|403 Forbidden| FORB["Sin permisos<br/>1. Membresia TenantUser activa?<br/>2. @RequirePlatformAdmin en endpoint global?<br/>3. @RequirePermissions correcto?<br/>4. Cache de TenantGuard expirado?"]
    
    TYPE -->|404 Not Found| NOTF["No encuentra datos<br/>1. RLS bloqueando? (verificar SET LOCAL)<br/>2. Extension filtro tenantId incorrecto?<br/>3. isActive = false (soft-delete)?<br/>4. Dato pertenece a otro tenant? (correcto: 404 no 403)"]
    
    TYPE -->|500 Internal Error| INT["Error inesperado<br/>1. findUnique en modelo tenant-scoped? (usar findFirst)<br/>2. Extension fail-closed sin contexto?<br/>3. RLS policy mal configurada?<br/>4. $transaction + SET LOCAL correcto?"]
    
    TYPE -->|Datos de otro tenant visibles| LEAK["FUGA DE DATOS (CRITICO)<br/>1. RLS deshabilitado?<br/>2. Modelo no en TENANT_SCOPED_MODELS?<br/>3. Platform admin sin audit?<br/>4. SET LOCAL no emitido? (sin $transaction)"]
    
    style LEAK fill:#F44336,color:#fff
    style AUTH fill:#FF9800,color:#fff
    style FORB fill:#FF9800,color:#fff
    style NOTF fill:#2196F3,color:#fff
    style INT fill:#9C27B0,color:#fff
```

### Tabla de Diagnostico por Sintoma

| Sintoma | Causa Probable | Archivo a Revisar | Solucion |
|---------|----------------|-------------------|----------|
| 401 en endpoint protegido | Middleware no popula contexto | `tenant-context.middleware.ts`, `tenant-context-source.ts` | Verificar que JWT tiene `tenant_id` claim y Passport lo puso en `req.user` |
| 401 al escribir tenant-scoped | Extension fail-closed sin tenantId | `tenant-scoped.extension.ts:70-74` | Verificar que ALS tiene tenantId antes de escribir |
| 403 en CUD de Plan/Tenant/User | No es platform admin | `platform-admin.guard.ts`, controller decorators | Usar token de platform admin o agregar decorator correcto |
| 403 "Not a member" en endpoint tenant | Membresia inactiva o no existe | `tenant.guard.ts:77-83`, `tenant_users` table | Verificar TenantUser con `isActive: true` para ese userId + tenantId |
| 404 al buscar registro que existe | Extension filtro por tenantId + RLS | `tenant-scoped.extension.ts:94-104` | Correcto si el registro es de otro tenant. Verificar contexto si es del propio tenant |
| 500 "findUnique not supported" | findUnique en modelo tenant-scoped | `tenant-scoped.extension.ts:95-97` | Cambiar a `findFirst({ where: { id } })` |
| Datos de otro tenant visibles | RLS deshabilitado o modelo no registrado | `tenant-scoped-models.ts`, migracion RLS | Verificar `TENANT_SCOPED_MODELS` incluye el modelo y RLS esta habilitado |
| Soft-delete no funciona | Extension no convierte delete -> update | `tenant-scoped.extension.ts:206-216`, `soft-delete.ts` | Verificar que el modelo esta en TENANT_SCOPED_MODELS |
| RLS no filtra nada | SET LOCAL no emitido (sin $transaction) | `tenant-scoped.extension.ts:115-133` | Usar `runInTenantTx()` para transacciones manuales |
| Logs sin tenantId/userId | Middleware no corre o customProps no lee ALS | `tenant-context.middleware.ts`, `logger.module.ts` | Verificar registro en `AppModule.configure()` |

### Logs Utiles para Debug

```typescript
// En cualquier service:
const ctx = this.tenantContext.getStore();
console.log('Context:', {
  tenantId: ctx?.tenantId,
  userId: ctx?.userId,
  isPlatformAdmin: ctx?.isPlatformAdmin,
  requestId: ctx?.requestId,
});
```

---

## 15. Tests de Anti-Leakage

Los tests de anti-leakage son el **CI gate critico** del sistema. Si fallan,
el build se bloquea.

### Archivos de Test

| Archivo | Que verifica |
|---------|-------------|
| `test/e2e/tenancy-anti-leakage.e2e-spec.ts` | Cross-tenant data access es imposible |
| `test/e2e/tenancy-crud.e2e-spec.ts` | CRUD funciona + platform admin guard |
| `test/e2e/tenancy-guard-coverage.e2e-spec.ts` | 100% endpoints protegidos por TenantGuard |
| `test/e2e/tenancy-membership-revocation.e2e-spec.ts` | Membresia revocada deniega acceso |
| `test/e2e/context-propagation.e2e-spec.ts` | ALS propaga contexto correctamente |
| `test/e2e/rls-secondary-defense.e2e-spec.ts` | RLS funciona sin la extension |
| `test/e2e/auth.e2e-spec.ts` | Flujo completo de autenticacion (spec 003) |

### Como Funciona el Test de Anti-Leakage

```mermaid
sequenceDiagram
    participant Test as E2E Test
    participant DB as PostgreSQL (Testcontainers)
    participant API as NestJS Server
    
    Test->>DB: Seed Tenant A + Tenant B con datos
    Test->>API: Request como usuario de Tenant A
    API-->>Test: Solo datos de Tenant A
    
    Test->>API: Request como usuario de Tenant A, buscar ID de Tenant B
    API-->>Test: 404 Not Found (no 403!)
    
    Test->>API: POST crear recurso con tenantId de Tenant B en body
    API-->>Test: Recurso creado con tenantId de Tenant A (extension override)
    
    Test->>DB: Verificacion directa: 0 registros de Tenant A en tablas de Tenant B
    DB-->>Test: Confirmado: aislamiento completo
```

### Test Context Source (Solo para Tests)

**Archivo**: `test/e2e/test-tenant-context-source.ts`

En tests e2e, se overridea `TENANT_CONTEXT_SOURCE` para inyectar contexto
via headers `x-test-tenant-id` y `x-test-user-id` en lugar de JWT. Esto
es **estrictamente para tests** y esta protegido por `NODE_ENV !== 'production'`.

---

## 16. Limitaciones Conocidas y Trabajo Futuro

### Limitaciones Actuales

| Limitacion | Impacto | Espec Futura |
|------------|---------|-------------|
| `findUnique` no soportado en modelos tenant-scoped | Usar `findFirst` en su lugar | N/A - por diseno |
| PlanGate guard no implementado | No se filtra acceso a modulos por Plan | Spec 008 (SaaS Admin) |
| Idempotency-Key no soportado en CUD | Retries de red pueden duplicar recursos | Spec 008 |
| Paginacion con `{ data, total }` en vez de `{ data, meta }` | Estructura no estandar | Spec 006 (Generic Repository) |
| Logica de paginacion duplicada en 4 services | Violacion DRY | Spec 006 |

### Trabajo Futuro por Spec

| Spec | Que anade al multi-tenancy |
|------|---------------------------|
| **003 - Authentication** | Login/logout, JWT con tenant_id claim, refresh tokens, account lockout |
| **004 - RBAC** | Roles/Permissions granulares, `@RequirePermissions()`, OwnershipScopeInterceptor (scopeFilter OWN) |
| **005 - Audit Infrastructure** | AccessLog, ChangeDataCapture (CDC), append-only extension, superadmin audit |
| **006 - Generic Repository** | `TenantScopedRepository<T>`, DataTable response estandar, paginacion centralizada |
| **008 - SaaS Administration** | PlanGate guard, maxUsers/storage enforcement, tenant provisioning completo, idempotency |

---

## 17. Glosario

| Termino | Definicion |
|---------|-----------|
| **ALS** | AsyncLocalStorage - API de Node.js para almacenar datos por-request sin pasar parametros |
| **RLS** | Row-Level Security - mecanismo de PostgreSQL para restringir acceso a filas por politica |
| **Fail-closed** | Ante ambiguedad, negar acceso (lo opuesto a fail-open que permite acceso) |
| **Tenant-scoped** | Entidad que pertenece a un tenant especifico (tiene `tenant_id` + RLS) |
| **Platform-global** | Entidad que no pertenece a ningun tenant (Plan, Tenant, User) |
| **Soft-delete** | Marcar `isActive = false` en vez de borrar fisicamente |
| **SET LOCAL** | Comando PostgreSQL que setea una variable solo para la transaccion actual |
| **$transaction** | Prisma interactive transaction que reserva una conexion del pool |
| **Anti-leakage** | Test que verifica que datos de un tenant nunca son visibles para otro |
| **Defense in depth** | Estrategia de seguridad con multiples capas independientes |
| **Context propagation** | Mecanismo para pasar tenantId/userId a traves de todas las capas sin parametros |
| **Idempotency** | Propiedad donde ejecutar la misma operacion multiples veces produce el mismo resultado |
