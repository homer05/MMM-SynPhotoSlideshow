import fs from 'node:fs';

const asCount = (value) => {
  if (typeof value === 'number') {
    return value;
  }
  return 0;
};

const keysOf = (capture, field) => capture[field] || [];

const quarantineDropped = (before, after) => {
  const stillQuarantined = new Set(keysOf(after, 'quarantineKeys'));
  const displayed = new Set(keysOf(after, 'displayedKeys'));
  return keysOf(before, 'quarantineKeys').filter((key) => {
    if (stillQuarantined.has(key)) {
      return false;
    }
    return !displayed.has(key);
  });
};

const identityReasons = (before, after) => {
  const reasons = [];
  if (before.instanceKey !== after.instanceKey) {
    reasons.push('instance-identity');
  }
  if (before.sourceFingerprint !== after.sourceFingerprint) {
    reasons.push('source-identity');
  }
  if (before.schemaVersion !== 1 || after.schemaVersion !== 1) {
    reasons.push('schema');
  }
  if (before.schemaStatus !== 'ok' || after.schemaStatus !== 'ok') {
    reasons.push('schema-status');
  }
  return reasons;
};

const cycleReasons = (before, after) => {
  const reasons = [];
  if (after.cycleId < before.cycleId) {
    reasons.push('cycle-rewind');
    return reasons;
  }
  if (after.cycleId > before.cycleId + 1) {
    reasons.push('cycle-skip');
  }
  return reasons;
};

const progressReasons = (before, after) => {
  const reasons = [];
  const catalogSame = before.catalogFingerprint === after.catalogFingerprint;
  if (catalogSame && after.displayedCount < before.displayedCount) {
    reasons.push('displayed-loss');
  }
  if (after.unexpectedRepeats > before.unexpectedRepeats) {
    reasons.push('unexpected-repeats');
  }
  return reasons;
};

const queueReasons = (before, after) => {
  const reasons = [];
  const catalogUnchanged = before.catalogFingerprint === after.catalogFingerprint;
  if (catalogUnchanged && after.newcomerCount > before.newcomerCount) {
    reasons.push('newcomer-growth');
  }
  if (quarantineDropped(before, after).length > 0) {
    reasons.push('quarantine-drop');
  }
  return reasons;
};

const missingIds = (before, after, field) => {
  const afterSet = new Set(keysOf(after, field));
  return keysOf(before, field).filter((key) => !afterSet.has(key));
};

const hasList = (capture, field) => Array.isArray(capture[field]);

const lostPending = (before, after) => {
  if (!hasList(before, 'pendingKeys') || !hasList(after, 'pendingKeys')) {
    return false;
  }
  const displayed = new Set(keysOf(after, 'displayedKeys'));
  const quarantined = new Set(keysOf(after, 'quarantineKeys'));
  return missingIds(before, after, 'pendingKeys').some((key) => {
    if (displayed.has(key)) {
      return false;
    }
    return !quarantined.has(key);
  });
};

const lostAccounted = (before, after) => {
  if (!hasList(before, 'pendingKeys') || !hasList(after, 'pendingKeys')) {
    return false;
  }
  const afterIds = new Set([
    ...keysOf(after, 'displayedKeys'),
    ...keysOf(after, 'pendingKeys'),
    ...keysOf(after, 'quarantineKeys'),
    ...keysOf(after, 'newcomerKeys')
  ]);
  const beforeIds = [
    ...keysOf(before, 'displayedKeys'),
    ...keysOf(before, 'pendingKeys'),
    ...keysOf(before, 'quarantineKeys'),
    ...keysOf(before, 'newcomerKeys')
  ];
  return beforeIds.some((key) => !afterIds.has(key));
};

const identitySetReasons = (before, after) => {
  const reasons = [];
  if (before.catalogFingerprint !== after.catalogFingerprint) {
    return reasons;
  }
  if (missingIds(before, after, 'displayedKeys').length > 0) {
    reasons.push('displayed-identity');
  }
  if (lostAccounted(before, after)) {
    reasons.push('photo-id-loss');
  }
  if (lostPending(before, after)) {
    reasons.push('pending-loss');
  }
  return reasons;
};

const overlapCount = (capture, left, right) => {
  const rightSet = new Set(keysOf(capture, right));
  return keysOf(capture, left).filter((key) => rightSet.has(key)).length;
};

const overlapReasons = (after) => {
  const reasons = [];
  if (overlapCount(after, 'displayedKeys', 'quarantineKeys') > 0) {
    reasons.push('state-overlap');
  }
  if (overlapCount(after, 'newcomerKeys', 'displayedKeys') > 0) {
    reasons.push('newcomer-displayed');
  }
  return reasons;
};

const sameCycleReasons = (before, after) => {
  if (after.cycleId !== before.cycleId) {
    return [];
  }
  return [
    ...progressReasons(before, after),
    ...queueReasons(before, after),
    ...identitySetReasons(before, after),
    ...overlapReasons(after)
  ];
};

const watermarkReasons = (before, after) => {
  const reasons = [];
  if (asCount(after.journalWatermark) < asCount(before.journalWatermark)) {
    reasons.push('watermark-rewind');
  }
  return reasons;
};

const cycleEvidenceProven = (before, after) => {
  if (!Array.isArray(after.cycleEvents)) {
    return false;
  }
  const previous = asCount(before.journalWatermark);
  const watermark = asCount(after.journalWatermark);
  return after.cycleEvents.some((event) => {
    if (!event || event.cycleId !== after.cycleId) {
      return false;
    }
    if (typeof event.seq !== 'number' || event.seq <= previous || event.seq > watermark) {
      return false;
    }
    if (before.sourceFingerprint && event.sourceFingerprint !== before.sourceFingerprint) {
      return false;
    }
    return true;
  });
};

const cycleProof = (before, after) => {
  if (after.cycleId !== before.cycleId + 1) {
    return [];
  }
  if (cycleEvidenceProven(before, after)) {
    return [];
  }
  return ['cycle-inconclusive'];
};

const completedCycleReasons = (before, after) => {
  const reasons = [];
  if (after.cycleId === before.cycleId) {
    return reasons;
  }
  if (typeof before.completedCycles !== 'number' || typeof after.completedCycles !== 'number') {
    return reasons;
  }
  if (after.completedCycles < before.completedCycles) {
    reasons.push('completed-cycles');
  }
  return reasons;
};

const failed = (reasons) => ({
  pass: false,
  reasons
});

const normalizeList = (value) => {
  if (value && Array.isArray(value.instances)) {
    return value.instances;
  }
  return [value];
};

const evaluateOne = (before, after) => {
  if (!before || !after) {
    return failed(['missing-capture']);
  }
  const identity = identityReasons(before, after);
  if (identity.length > 0) {
    return failed(identity);
  }
  const reasons = [
    ...cycleReasons(before, after),
    ...cycleProof(before, after),
    ...sameCycleReasons(before, after),
    ...completedCycleReasons(before, after),
    ...watermarkReasons(before, after)
  ];
  return {
    pass: reasons.length === 0,
    reasons
  };
};

export const evaluateHealth = (before, after) => {
  const left = normalizeList(before);
  const right = normalizeList(after);
  if (left.length === 0 || right.length === 0) {
    return failed(['empty-instances']);
  }
  if (left.length !== right.length) {
    return failed(['instance-set']);
  }
  return left.reduce((result, item, index) => {
    const next = evaluateOne(item, right[index]);
    return {
      pass: result.pass && next.pass,
      reasons: [...result.reasons, ...next.reasons]
    };
  }, {
    pass: true,
    reasons: []
  });
};

const readCapture = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

const writeResult = (result) => {
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.pass) {
    process.exit(0);
  }
  process.exit(1);
};

const main = () => {
  const [, , beforeFile, afterFile] = process.argv;
  if (!beforeFile || !afterFile) {
    process.stderr.write('usage: evaluate-health.mjs <before.json> <after.json>\n');
    process.exit(2);
  }
  writeResult(evaluateHealth(readCapture(beforeFile), readCapture(afterFile)));
};

if (process.argv[1] && process.argv[1].endsWith('evaluate-health.mjs')) {
  main();
}
