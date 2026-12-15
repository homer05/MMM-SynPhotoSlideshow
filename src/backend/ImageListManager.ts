/**
 * ImageListManager.ts
 *
 * Manages the image list, sorting, shuffling, and tracking shown images
 */

import FileSystem from 'node:fs';
import * as path from 'node:path';
import Log from './Logger';
import type { ModuleConfig, PhotoItem } from '../types';

class ImageListManager {
  private imageList: PhotoItem[] = [];

  private nextBatchList: PhotoItem[] = []; // Preloaded next batch

  private alreadyShownSet: Set<string> = new Set();

  public index = 0;

  private currentBatchOffset: number = 0; // Track current batch offset for pagination

  private readonly trackerFilePath: string;

  constructor() {
    // Use absolute path relative to module directory (same location as photo_metadata.json)
    // Two levels up from compiled JS location (dist/backend -> dist -> module root)
    const moduleDir = path.join(__dirname, '..', '..');
    this.trackerFilePath = path.join(moduleDir, 'filesShownTracker.txt');
    Log.debug(`Tracker file path: ${this.trackerFilePath}`);
  }

  /**
   * Shuffle array randomly using Fisher-Yates algorithm
   * Seeds randomization with current timestamp to ensure different order on each restart
   */
  private shuffleArray(array: PhotoItem[]): PhotoItem[] {
    const shuffled = [...array];

    // Create a simple seeded random number generator using current time
    // This ensures different shuffle patterns on each restart
    let seed = Date.now();
    const seededRandom = (): number => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };

    // First pass: shuffle with seeded random to break restart patterns
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(seededRandom() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }

    // Second pass: shuffle with Math.random for additional randomness
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }

    return shuffled;
  }

  /**
   * Sort by filename
   */
  private sortByFilename(a: PhotoItem, b: PhotoItem): number {
    const aL = a.path.toLowerCase();
    const bL = b.path.toLowerCase();
    if (aL > bL) return 1;
    return -1;
  }

  /**
   * Sort by created date
   */
  private sortByCreated(a: PhotoItem, b: PhotoItem): number {
    return a.created - b.created;
  }

  /**
   * Sort by modified date
   */
  private sortByModified(a: PhotoItem, b: PhotoItem): number {
    return a.modified - b.modified;
  }

  /**
   * Sort image list based on configuration
   */
  private sortImageList(
    imageList: PhotoItem[],
    sortBy: string,
    sortDescending: boolean
  ): PhotoItem[] {
    let sortedList: PhotoItem[];

    switch (sortBy) {
      case 'created':
        Log.debug('Sorting by created date...');
        imageList.sort(this.sortByCreated);
        sortedList = imageList;
        break;
      case 'modified':
        Log.debug('Sorting by modified date...');
        imageList.sort(this.sortByModified);
        sortedList = imageList;
        break;
      default:
        Log.debug('Sorting by name...');
        imageList.sort(this.sortByFilename);
        sortedList = imageList;
    }

    if (sortDescending === true) {
      Log.debug('Reversing sort order...');
      sortedList.reverse();
    }

    return sortedList;
  }

  /**
   * Read the shown images tracker file
   */
  /**
   * Read shown images tracker (public for external access)
   */
  readShownImagesTracker(): Set<string> {
    try {
      const filesShown = FileSystem.readFileSync(this.trackerFilePath, 'utf8');
      const listOfShownFiles = filesShown
        .split(/\r?\n/u)
        .filter((line: string) => line.trim() !== '')
        .map((line: string) => {
          // Handle both formats: "ID|path" and "path"
          // Extract path (everything after | or the whole line if no |)
          const parts = line.split('|');
          return parts.length > 1 ? parts[1] : parts[0];
        });
      Log.info(`Found ${listOfShownFiles.length} files in tracker`);
      return new Set(listOfShownFiles);
    } catch {
      Log.info('No tracker file found, starting fresh');
      return new Set();
    }
  }

  /**
   * Add an image to the shown tracker
   * @param imgPath - Image path/filename
   * @param synologyId - Optional Synology photo ID for better tracking
   */
  addImageToShown(imgPath: string, synologyId?: number): void {
    this.alreadyShownSet.add(imgPath);

    try {
      // Format: ID|path or just path if no ID
      const trackerEntry = synologyId ? `${synologyId}|${imgPath}` : imgPath;

      Log.debug(
        `Attempting to add image to tracker: ${trackerEntry} (file: ${this.trackerFilePath})`
      );

      if (FileSystem.existsSync(this.trackerFilePath)) {
        FileSystem.appendFileSync(this.trackerFilePath, `${trackerEntry}\n`);
        Log.debug(`Successfully appended image to tracker: ${trackerEntry}`);
      } else {
        // Ensure directory exists before writing
        const trackerDir = path.dirname(this.trackerFilePath);
        try {
          FileSystem.mkdirSync(trackerDir, { recursive: true });
          Log.debug(`Created tracker directory: ${trackerDir}`);
        } catch (error) {
          // Directory might already exist, ignore error
          Log.debug(
            `Tracker directory already exists or error creating: ${(error as Error).message}`
          );
        }
        FileSystem.writeFileSync(this.trackerFilePath, `${trackerEntry}\n`, {
          flag: 'wx'
        });
        Log.debug(`Created tracker file and added image: ${trackerEntry}`);
      }

      // Verify the write was successful
      if (FileSystem.existsSync(this.trackerFilePath)) {
        const content = FileSystem.readFileSync(this.trackerFilePath, 'utf8');
        if (
          content.includes(imgPath) ||
          (synologyId && content.includes(String(synologyId)))
        ) {
          Log.debug(`Verified: Image ${trackerEntry} is in tracker file`);
        } else {
          Log.warn(
            `Warning: Image ${trackerEntry} was written but not found in tracker file content`
          );
        }
      }
    } catch (error) {
      Log.error(
        `Failed to write to tracker file ${this.trackerFilePath}: ${(error as Error).message}`
      );
      Log.error(`Error details: ${JSON.stringify(error)}`);
    }
  }

  /**
   * Reset the shown images tracker
   */
  resetShownImagesTracker(): void {
    try {
      FileSystem.writeFileSync(this.trackerFilePath, '', 'utf8');
      this.alreadyShownSet.clear();
      Log.info('Reset shown images tracker');
    } catch (err) {
      Log.error('Error resetting tracker:', err);
    }
  }

  /**
   * Prepare final image list based on configuration
   * @param images - Images to prepare
   * @param config - Module configuration
   * @param isPreload - If true, store as next batch instead of replacing current list
   */
  prepareImageList(
    images: PhotoItem[],
    config: ModuleConfig,
    isPreload: boolean = false
  ): PhotoItem[] {
    const workingList = [...images];

    // Load shown images tracker if needed
    if (config.showAllImagesBeforeRestart) {
      this.alreadyShownSet = this.readShownImagesTracker();
    }

    // Filter out already shown images
    let imageListToUse = config.showAllImagesBeforeRestart
      ? workingList.filter((image) => !this.alreadyShownSet.has(image.path))
      : workingList;

    // If configured to show all images before restart, but the filter removed
    // every image (i.e. all images were previously shown), reset the tracker
    // and use the full list again so the slideshow can continue cycling.
    if (
      config.showAllImagesBeforeRestart &&
      imageListToUse.length === 0 &&
      workingList.length > 0 &&
      !isPreload // Only reset tracker when not preloading
    ) {
      Log.info('All images were previously shown — resetting shown tracker');
      this.resetShownImagesTracker();
      // Rebuild the list after clearing tracker
      imageListToUse = workingList;
    }

    if (!isPreload) {
      Log.info(
        `Skipped ${workingList.length - imageListToUse.length} already shown files`
      );
    }

    // Randomize or sort
    let finalImageList: PhotoItem[];
    if (config.randomizeImageOrder) {
      finalImageList = this.shuffleArray(imageListToUse);
    } else {
      finalImageList = this.sortImageList(
        imageListToUse,
        config.sortImagesBy,
        config.sortImagesDescending
      );
    }

    if (isPreload) {
      // Store as next batch without replacing current list
      this.nextBatchList = finalImageList;
      Log.info(`Preloaded next batch with ${finalImageList.length} images`);
      return finalImageList;
    }

    this.imageList = finalImageList;
    this.index = 0;

    Log.info(`Final image list contains ${this.imageList.length} files`);
    return this.imageList;
  }

  /**
   * Get next image from the list
   * @returns PhotoItem or null if list is empty
   * @returns null if all images in current batch have been shown (indicates need to load next batch)
   */
  getNextImage(): PhotoItem | null {
    if (!this.imageList.length) {
      return null;
    }

    // Check if we've shown all images in the current batch
    if (this.index >= this.imageList.length) {
      Log.info('All images in current batch have been shown');
      return null; // Signal to load next batch
    }

    const image = this.imageList[this.index++];
    Log.info(
      `Displaying image ${this.index}/${this.imageList.length}: "${image.path}"`
    );

    return image;
  }

  /**
   * Check if all images in current batch have been shown
   */
  areAllImagesShown(): boolean {
    return this.index >= this.imageList.length;
  }

  /**
   * Get current batch offset
   */
  getCurrentBatchOffset(): number {
    return this.currentBatchOffset;
  }

  /**
   * Set current batch offset
   */
  setCurrentBatchOffset(offset: number): void {
    this.currentBatchOffset = offset;
  }

  /**
   * Increment batch offset by batch size
   */
  incrementBatchOffset(batchSize: number): void {
    this.currentBatchOffset += batchSize;
  }

  /**
   * Check if next batch is preloaded
   */
  hasNextBatchPreloaded(): boolean {
    return this.nextBatchList.length > 0;
  }

  /**
   * Switch to preloaded next batch
   */
  switchToNextBatch(): void {
    if (this.nextBatchList.length > 0) {
      Log.info(
        `Switching to preloaded batch with ${this.nextBatchList.length} images`
      );
      this.imageList = this.nextBatchList;
      this.nextBatchList = [];
      this.index = 0;
    }
  }

  /**
   * Get previous image from the list
   */
  getPreviousImage(): PhotoItem | null {
    // imageIndex is incremented after displaying, so -2 gets previous
    this.index -= 2;

    // Handle wrap-around to end of list
    if (this.index < 0) {
      this.index = 0;
    }

    return this.getNextImage();
  }

  /**
   * Check if list is empty
   */
  isEmpty(): boolean {
    return this.imageList.length === 0;
  }

  /**
   * Get current list
   */
  getList(): PhotoItem[] {
    return this.imageList;
  }

  /**
   * Reset to beginning
   */
  reset(): void {
    this.index = 0;
  }
}

export default ImageListManager;
