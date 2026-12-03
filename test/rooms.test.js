// Rooms: listing, empty rooms, room buttons saved, and removed devices dropped from steps.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { Store } = require('../src/store');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rooms-'));
const s = new Store(dir);
const display = s.addDevice({ name: 'Display', ip: '10.0.0.10', port: 23, room: 'Meeting Room 1' });
const sw = s.addDevice({ name: 'Switcher', ip: '10.0.0.11', port: 23, room: 'Meeting Room 1' });
s.addDevice({ name: 'Camera', ip: '10.0.0.12', port: 80, room: 'Meeting Room 10' });
s.addRoom('Meeting Room 2');
s.addRoom('  ');
assert.deepStrictEqual(s.listRooms(), ['Meeting Room 1', 'Meeting Room 2', 'Meeting Room 10'], 'natural order, empty name ignored');

s.setRoomControl('Meeting Room 1', {
  powerOn: { label: 'System On', color: '#22a35a', steps: [{ deviceId: display.id, payload: 'PWR ON', delayMs: 3000 }, { deviceId: display.id, payload: 'INPUT HDMI1' }, { deviceId: sw.id, payload: '1!' }] },
  sources: [{ label: 'Laptop', steps: [{ deviceId: sw.id, payload: '2!' }] }],
});
const reopened = new Store(dir);
assert.strictEqual(reopened.getRoomControl('Meeting Room 1').powerOn.steps.length, 3, 'saved to disk');
reopened.removeDevice(sw.id);
const after = new Store(dir).getRoomControl('Meeting Room 1');
assert.deepStrictEqual(after.powerOn.steps.map((st) => st.payload), ['PWR ON', 'INPUT HDMI1'], 'removed device leaves the steps');
assert.strictEqual(after.sources[0].steps.length, 0);
assert.strictEqual(new Store(dir).getRoomControl('Nowhere'), null);
console.log('rooms: all tests passed');
