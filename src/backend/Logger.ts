/**
 * Logger.ts
 *
 * Abstraction layer for MagicMirror logger
 * Provides consistent logging with module prefix
 */

const LOG_PREFIX = '[MMM-SynPhotoSlideshow]';

type LogLevel = 'error' | 'warn' | 'info' | 'debug';

interface LoggerInterface {
  info(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  debug(message: string, ...args: unknown[]): void;
  log(message: string, ...args: unknown[]): void;
}

class Logger {
  // Lazily load the MagicMirror logger when first needed
  private _log: LoggerInterface | null = null;

  private _logLevel: LogLevel = 'info';

  /**
   * Set the log level
   * @param level - The minimum log level to display
   */
  setLogLevel(level: LogLevel): void {
    this._logLevel = level;
  }

  /**
   * Get the current log level
   */
  getLogLevel(): LogLevel {
    return this._logLevel;
  }

  /**
   * Check if a log level should be displayed
   * @private
   */
  private _shouldLog(level: LogLevel): boolean {
    const levels: LogLevel[] = ['error', 'warn', 'info', 'debug'];
    const currentLevelIndex = levels.indexOf(this._logLevel);
    const messageLevelIndex = levels.indexOf(level);
    return messageLevelIndex <= currentLevelIndex;
  }

  /**
   * Get the MagicMirror logger instance
   * @private
   */
  private _getLogger(): LoggerInterface {
    if (!this._log) {
      // F21 – try MagicMirror logger from several runtime layouts
      const candidates = [
        '../../../js/logger.js', // jest / src layout
        '../../js/logger.js', // module nested under modules/
        '../js/logger.js' // unexpected but harmless
      ];
      for (const candidate of candidates) {
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          this._log = require(candidate) as LoggerInterface;
          break;
        } catch {
          // try next
        }
      }
      if (!this._log) {
        this._log = console;
      }
    }
    return this._log;
  }

  /**
   * Format message with module prefix. F27 – never echo raw base64 image payloads.
   * @private
   */
  private _formatMessage(message: string): string {
    let text = message;
    if (typeof text === 'string' && text.includes('data:image')) {
      text = text.replace(
        /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gu,
        'data:image/…;base64,[redacted]'
      );
    }
    if (
      typeof text === 'string' &&
      text.length > 500 &&
      /[A-Za-z0-9+/=]{200,}/u.test(text)
    ) {
      text = `${text.slice(0, 120)}…[redacted long payload]`;
    }
    if (typeof text === 'string' && text.startsWith(LOG_PREFIX)) {
      return text;
    }
    return `${LOG_PREFIX} ${text}`;
  }

  /**
   * Log info message
   */
  info(message: string, ...args: unknown[]): void {
    if (this._shouldLog('info')) {
      this._getLogger().info(this._formatMessage(message), ...args);
    }
  }

  /**
   * Log error message
   */
  error(message: string, ...args: unknown[]): void {
    if (this._shouldLog('error')) {
      this._getLogger().error(this._formatMessage(message), ...args);
    }
  }

  /**
   * Log warning message
   */
  warn(message: string, ...args: unknown[]): void {
    if (this._shouldLog('warn')) {
      this._getLogger().warn(this._formatMessage(message), ...args);
    }
  }

  /**
   * Log debug message
   */
  debug(message: string, ...args: unknown[]): void {
    if (this._shouldLog('debug')) {
      this._getLogger().debug(this._formatMessage(message), ...args);
    }
  }

  /**
   * Log general message
   */
  log(message: string, ...args: unknown[]): void {
    this._getLogger().log(this._formatMessage(message), ...args);
  }
}

// Export singleton instance
export default new Logger();
