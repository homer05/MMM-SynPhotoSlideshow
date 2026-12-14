/**
 * ImageDisplayLogger.ts
 *
 * Logs image display information to a debug logfile
 * Only active when logLevel is set to 'debug'
 */

import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import Log from './Logger';
import type { ImageInfo } from '../types';

class ImageDisplayLogger {
  private logFilePath: string;
  private isEnabled: boolean = false;
  private logFileInitialized: boolean = false;

  constructor(cacheDirPath?: string) {
    // Log file in module directory (same directory as photo_metadata.json)
    // Use the same path calculation as ExifExtractor for consistency
    if (cacheDirPath) {
      // Store log file in parent directory of cache (outside cache, same as photo_metadata.json)
      const moduleDir = path.dirname(cacheDirPath);
      this.logFilePath = path.join(moduleDir, 'image_display_debug.log');
    } else {
      // Default location: module root (two levels up from compiled JS location)
      const moduleDir = path.join(__dirname, '..', '..');
      this.logFilePath = path.join(moduleDir, 'image_display_debug.log');
    }
    Log.debug(`Image display log file path: ${this.logFilePath}`);
  }

  /**
   * Enable or disable the logger
   * Should be called when logLevel changes
   */
  setEnabled(enabled: boolean): void {
    this.isEnabled = enabled;
    if (enabled && !this.logFileInitialized) {
      this.initializeLogFile().catch((error) => {
        Log.warn(`Failed to initialize image display log file: ${(error as Error).message}`);
      });
    }
  }

  /**
   * Initialize log file with header
   */
  private async initializeLogFile(): Promise<void> {
    try {
      const header = 'Anzeige-Datum\tAnzeige-Uhrzeit\tBildID\tFilename\tBild-Datum\tBild-Uhrzeit\tGeolocation\tShortAddress\n';
      await fsPromises.writeFile(this.logFilePath, header, 'utf8');
      this.logFileInitialized = true;
      Log.debug(`Image display log file initialized: ${this.logFilePath}`);
    } catch (error) {
      Log.warn(`Failed to initialize log file: ${(error as Error).message}`);
      throw error;
    }
  }

  /**
   * Log image display information
   * @param imageinfo - Image information
   * @param synologyId - Optional Synology photo ID
   */
  async logImageDisplay(imageinfo: ImageInfo, synologyId?: number): Promise<void> {
    if (!this.isEnabled) {
      return;
    }

    try {
      // Get current date and time when image is displayed (CET/CEST)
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

      // Extract information
      // Use synologyId if available, otherwise use identifier
      const imageId = synologyId ? String(synologyId) : (imageinfo.identifier || 'unknown');
      
      const filename = path.basename(imageinfo.path) || 'unknown';
      
      // Parse date and time from captureDate (UTC format)
      let imageDate = '';
      let imageTime = '';
      if (imageinfo.metadata?.captureDate) {
        try {
          const dateObj = new Date(imageinfo.metadata.captureDate);
          if (!isNaN(dateObj.getTime())) {
            // Format: DD.MM.YYYY
            imageDate = dateObj.toLocaleDateString('de-DE', {
              timeZone: 'Europe/Berlin',
              day: '2-digit',
              month: '2-digit',
              year: 'numeric'
            });
            // Format: HH:MM:SS
            imageTime = dateObj.toLocaleTimeString('de-DE', {
              timeZone: 'Europe/Berlin',
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit'
            });
          }
        } catch {
          // Keep empty if parsing fails
        }
      }

      // Check if geolocation exists
      const hasGeolocation = imageinfo.metadata?.location ? 'X' : '';
      
      // Check if ShortAddress exists
      const hasShortAddress = imageinfo.metadata?.ShortAddress ? 'X' : '';

      // Format log line (tab-separated)
      // Order: Anzeige-Datum, Anzeige-Uhrzeit, BildID, Filename, Bild-Datum, Bild-Uhrzeit, Geolocation, ShortAddress
      const logLine = `${displayDate}\t${displayTime}\t${imageId}\t${filename}\t${imageDate}\t${imageTime}\t${hasGeolocation}\t${hasShortAddress}\n`;

      // Append to log file
      await fsPromises.appendFile(this.logFilePath, logLine, 'utf8');
    } catch (error) {
      Log.warn(`Failed to write to image display log file: ${(error as Error).message}`);
    }
  }
}

export default ImageDisplayLogger;
