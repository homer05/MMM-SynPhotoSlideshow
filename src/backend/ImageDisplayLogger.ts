/**
 * ImageDisplayLogger.ts
 *
 * Logs image display lifecycle events (IR43). Successful display lines are
 * written only after a validated ACK. F11: append-only init + size rotation.
 */

import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import Log from './Logger';
import type { ImageInfo } from '../types';

export type DisplayLogEvent =
  | 'download-started'
  | 'cache-hit'
  | 'display-requested'
  | 'display-success'
  | 'display-failed'
  | 'manual-reshow';

const MAX_LOG_BYTES = 5 * 1024 * 1024;

class ImageDisplayLogger {
  private logFilePath: string;

  private isEnabled = false;

  private logFileInitialized = false;

  constructor(cacheDirPath?: string) {
    if (cacheDirPath) {
      const moduleDir = path.dirname(cacheDirPath);
      this.logFilePath = path.join(moduleDir, 'image_display_debug.log');
    } else {
      const moduleDir = path.join(__dirname, '..', '..');
      this.logFilePath = path.join(moduleDir, 'image_display_debug.log');
    }
    Log.debug(`Image display log file path: ${this.logFilePath}`);
  }

  setEnabled(enabled: boolean): void {
    this.isEnabled = enabled;
    if (enabled && !this.logFileInitialized) {
      this.initializeLogFile().catch((error) => {
        Log.warn(
          `Failed to initialize image display log file: ${(error as Error).message}`
        );
      });
    }
  }

  /**
   * F11 – create header only when missing; never truncate an existing log.
   */
  private async initializeLogFile(): Promise<void> {
    try {
      const header =
        'Event\tAnzeige-Datum\tAnzeige-Uhrzeit\tBildID\tFilename\tBild-Datum\tBild-Uhrzeit\tGeolocation\tShortAddress\n';
      if (fs.existsSync(this.logFilePath)) {
        this.logFileInitialized = true;
        return;
      }
      await fsPromises.writeFile(this.logFilePath, header, 'utf8');
      this.logFileInitialized = true;
      Log.debug(`Image display log file initialized: ${this.logFilePath}`);
    } catch (error) {
      Log.warn(`Failed to initialize log file: ${(error as Error).message}`);
      throw error;
    }
  }

  private async maybeRotate(): Promise<void> {
    try {
      const stat = await fsPromises.stat(this.logFilePath);
      if (stat.size < MAX_LOG_BYTES) return;
      const rotated = `${this.logFilePath}.${Date.now()}.bak`;
      await fsPromises.rename(this.logFilePath, rotated);
      this.logFileInitialized = false;
      await this.initializeLogFile();
      Log.info(`Rotated image display log (>${MAX_LOG_BYTES} bytes)`);
    } catch {
      // best-effort
    }
  }

  async logEvent(
    event: DisplayLogEvent,
    imageinfo: Pick<ImageInfo, 'identifier' | 'path' | 'metadata'>,
    synologyId?: number
  ): Promise<void> {
    if (!this.isEnabled) return;
    if (!this.logFileInitialized) {
      await this.initializeLogFile();
    }
    try {
      await this.maybeRotate();
      const now = new Date();
      const displayDate = now.toLocaleDateString('de-DE', {
        timeZone: 'Europe/Berlin',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric'
      });
      const displayTime = now.toLocaleTimeString('de-DE', {
        timeZone: 'Europe/Berlin',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
      const imageId = synologyId
        ? String(synologyId)
        : imageinfo.identifier || 'unknown';
      const filename = path.basename(imageinfo.path) || 'unknown';
      let imageDate = '';
      let imageTime = '';
      if (imageinfo.metadata?.captureDate) {
        try {
          const dateObj = new Date(imageinfo.metadata.captureDate);
          if (!Number.isNaN(dateObj.getTime())) {
            imageDate = dateObj.toLocaleDateString('de-DE', {
              timeZone: 'Europe/Berlin',
              day: '2-digit',
              month: '2-digit',
              year: 'numeric'
            });
            imageTime = dateObj.toLocaleTimeString('de-DE', {
              timeZone: 'Europe/Berlin',
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit'
            });
          }
        } catch {
          // keep empty
        }
      }
      const hasGeolocation = imageinfo.metadata?.location ? 'X' : '';
      const hasShortAddress = imageinfo.metadata?.ShortAddress ? 'X' : '';
      const logLine = `${event}\t${displayDate}\t${displayTime}\t${imageId}\t${filename}\t${imageDate}\t${imageTime}\t${hasGeolocation}\t${hasShortAddress}\n`;
      await fsPromises.appendFile(this.logFilePath, logLine, 'utf8');
    } catch (error) {
      Log.warn(
        `Failed to write to image display log file: ${(error as Error).message}`
      );
    }
  }

  /** @deprecated use logEvent('display-success') after ACK (IR43) */
  async logImageDisplay(
    imageinfo: ImageInfo,
    synologyId?: number
  ): Promise<void> {
    await this.logEvent('display-success', imageinfo, synologyId);
  }
}

export default ImageDisplayLogger;
