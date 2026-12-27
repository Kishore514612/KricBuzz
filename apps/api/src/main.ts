import 'reflect-metadata';
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { ApiExceptionFilter } from './common/api-exception.filter';
import { RealtimeService } from './realtime/realtime.service';
import { SimulatorService } from './simulator/simulator.service';

config({ path: resolve(__dirname, '..', '..', '..', '.env') });

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  try {
    app.setGlobalPrefix('api');
    app.use(helmet());
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: false,
      }),
    );
    app.enableCors({
      origin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
    });
    app.useGlobalFilters(new ApiExceptionFilter());
    if (process.env.NODE_ENV === 'production') {
      const express = app.getHttpAdapter().getInstance();
      express.set('trust proxy', 1);
      app.use((request: Request, response: Response, next: NextFunction) => {
        if (request.secure) {
          next();
          return;
        }
        response.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'HTTPS is required.',
          },
        });
      });
    }

    app.enableShutdownHooks();
    await app.get(RealtimeService).attach(app.getHttpServer());
    const port = Number(process.env.API_PORT ?? 3001);
    await app.listen(port);
    app.get(SimulatorService).start();
  } catch (error) {
    await app.close();
    throw error;
  }
}

void bootstrap().catch((error: unknown) => {
  console.error('API startup failed', error);
  process.exitCode = 1;
});

