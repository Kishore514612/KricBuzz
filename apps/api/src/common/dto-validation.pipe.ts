import { Type, ValidationPipe } from '@nestjs/common';

export function dtoValidationPipe(expectedType: Type<unknown>): ValidationPipe {
  return new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: false,
    expectedType,
  });
}
