import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import helmet from 'helmet';
import { appRole, servesHttp } from './common/app-role';

async function bootstrap() {
  // Worker process (APP_ROLE=worker): background drivers only — pgmq queue worker +
  // lottery/alerts/treasury schedulers — bootstrapped WITHOUT an HTTP listener. The PM2
  // ecosystem (ecosystem.config.js) runs N clustered 'api' processes + 1 'worker'.
  if (!servesHttp()) {
    const app = await NestFactory.createApplicationContext(AppModule);
    app.enableShutdownHooks(); // SIGINT/SIGTERM → onModuleDestroy → clearInterval on the drivers
    console.log('⚙️ Worker process running (APP_ROLE=worker — queue worker + schedulers, no HTTP)');
    return;
  }

  const app = await NestFactory.create(AppModule);

  // Security headers
  app.use(helmet());

  // CORS
  app.enableCors({
    origin: process.env.ALLOWED_ORIGINS?.split(',') || '*',
    credentials: true,
  });

  // Global validation pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true, // strip unknown fields
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  // Global prefix
  app.setGlobalPrefix('api/v1');

  // Graceful shutdown (PM2 reload/stop): finish in-flight requests, run onModuleDestroy.
  app.enableShutdownHooks();

  const port = process.env.PORT || 3000;
  await app.listen(port);
  console.log(`🚀 Backend running on http://localhost:${port}/api/v1 (APP_ROLE=${appRole()})`);

  // Under PM2 cluster with wait_ready: signal this instance only AFTER listen() succeeded,
  // so `pm2 reload` swaps instances with zero dropped requests.
  if (process.send) process.send('ready');
}
bootstrap();
