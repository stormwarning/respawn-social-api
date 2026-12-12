import { pino, stdSerializers } from 'pino'
import { config } from './config.js'

/**
 * Structured logger.
 *
 * Backend concept: in production you want logs as JSON (machine-parseable, so
 * hosting platforms can search/alert on them). In local dev that's unreadable,
 * so we pretty-print with colors instead. Same logger, two output styles.
 */
// pino only serializes an Error under `err` by default; the codebase logs them
// as `{ error }`, which otherwise comes out as `{}` with no message or stack.
const serializers = { error: stdSerializers.err }

export const logger = pino(
	config.NODE_ENV === 'development'
		? {
				level: 'debug',
				serializers,
				transport: {
					target: 'pino-pretty',
					options: { colorize: true, translateTime: 'HH:MM:ss' },
				},
			}
		: { level: 'info', serializers },
)
