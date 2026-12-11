import pino from 'pino';

// Server-side logger. Writes JSON to stdout; the Datadog agent picks it up
// via container log collection and parses it as `source: nodejs` (the
// autodiscovery annotation is set on the Deployment by the platform).
//
// Field naming matches Datadog's standard attributes — `timestamp`, `level`,
// `message` — so logs land in the right columns without relying on the
// agent's automatic remap of pino's default `time`/`msg` keys.
//
// `console.log` also reaches Datadog (parsed as plain text), but JSON via
// pino is preferred so logs are searchable by structured fields.
const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  // pid/hostname are added by the DD agent from container metadata; drop
  // pino's defaults so they don't show up duplicated.
  base: undefined,
  timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
  formatters: {
    level: (label) => ({ level: label }),
  },
  messageKey: 'message',
});

export default logger;
