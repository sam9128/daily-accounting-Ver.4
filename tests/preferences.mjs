import assert from 'node:assert/strict';
import { driveSyncDue } from '../src/lib/preferences.js';

const now = Date.parse('2026-12-24T12:00:00.000Z');
const dayAgo = '2026-12-23T11:00:00.000Z';
const hourAgo = '2026-12-24T11:00:00.000Z';

assert.equal(driveSyncDue({}, now), true, 'No interval keeps syncing on every submit.');
assert.equal(driveSyncDue({ driveSyncHours: 24 }, now), true, 'A device that never synced is due.');
assert.equal(driveSyncDue({ driveSyncHours: 24, lastDriveSync: hourAgo }, now), false);
assert.equal(driveSyncDue({ driveSyncHours: 24, lastDriveSync: dayAgo }, now), true);
assert.equal(driveSyncDue({ driveSyncHours: 24, lastDriveSync: 'rubbish' }, now), true, 'An unreadable timestamp must not block syncing forever.');
assert.equal(driveSyncDue({ driveSyncHours: 720, lastDriveSync: dayAgo }, now), false);

console.log('Drive sync interval validation passed.');
