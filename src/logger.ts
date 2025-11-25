import pino, { type LoggerOptions } from 'pino';
import { config } from './config.js';

function buildLoggerOptions(): LoggerOptions {
  const options: LoggerOptions = {
    level: config.logLevel,
    base: undefined,
  };
  if (process.env.NODE_ENV === 'development') {
    options.transport = {
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'SYS:standard',
      },
    };
  }
  return options;
}

const sharedOptions = buildLoggerOptions();
export const logger = pino(sharedOptions);
export const fastifyLoggerOptions = buildLoggerOptions();
