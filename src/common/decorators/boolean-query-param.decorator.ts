import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';

/**
 * Boolean query parameter with correct coercion.
 *
 * The global `ValidationPipe` uses `transformOptions: { enableImplicitConversion:
 * true }`, which coerces the raw string to a boolean BEFORE a `@Transform`
 * runs — so `'false'` becomes `true`. Reading the untouched source value via
 * `obj[key]` (which still holds the raw string/boolean) gives correct
 * `'true'`/`true` → `true` and everything else → `false`.
 *
 * Reuse this instead of re-declaring the transform so the coercion rule has a
 * single source of truth across DTOs.
 */
export function BooleanQueryParam(): PropertyDecorator {
  return applyDecorators(
    IsOptional(),
    Transform(({ obj, key }) => {
      const raw = (obj as Record<string, unknown>)[key];
      return raw === true || raw === 'true';
    }),
    IsBoolean(),
  );
}
