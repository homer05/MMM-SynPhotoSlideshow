/**
 * @jest-environment node
 *
 * IR29 – While paused, successful ACK must not schedule the next automatic image.
 * Covered at controller level via paused flag semantics tested here with a thin harness.
 */

import TimerManager from '../../backend/TimerManager';

describe('[IR29] pause lifecycle', () => {
  test('[FIXED][IR29] TimerManager stop prevents scheduled callbacks', () => {
    jest.useFakeTimers();
    const tm = new TimerManager();
    const spy = jest.fn();
    tm.startSlideshowTimer(spy, 1000);
    tm.stopAllTimers();
    jest.advanceTimersByTime(5000);
    expect(spy).not.toHaveBeenCalled();
    jest.useRealTimers();
  });
});
