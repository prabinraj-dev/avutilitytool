const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_DATA = {
  devices: [],
  mappings: {},
  // Room control layouts, keyed by room name. Each button holds a list of steps
  // (device + command + delay), so one press can drive several devices.
  rooms: {},
  // Rooms created before any device was put in them.
  roomNames: [],
  settings: {
    heartbeatInterval: 10000,
    heartbeatMethod: 'tcp',
    theme: 'dark',
    updateUrl: '',
    autoCheckUpdates: true,
  },
};

// Everything is kept in one small JSON file under the OS's per-app data
// directory. Fine for the device counts an AV closet deals with; swap this
// class for a SQLite-backed one later without touching any of the IPC code.
const validPort = (p) => { const n = parseInt(p, 10); return n >= 1 && n <= 65535 ? n : null; };

class Store {
  constructor(userDataPath) {
    this.filePath = path.join(userDataPath, 'av-control-data.json');
    this.data = this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        ...JSON.parse(JSON.stringify(DEFAULT_DATA)), ...parsed, settings: { ...DEFAULT_DATA.settings, ...parsed.settings },
      };
    } catch (e) {
      return JSON.parse(JSON.stringify(DEFAULT_DATA));
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
  }

  listDevices() {
    return this.data.devices;
  }

  addDevice(device) {
    const record = {
      id: crypto.randomUUID(),
      name: device.name || 'Untitled device',
      ip: device.ip,
      port: validPort(device.port), // empty until known (for example after Get details)
      protocol: device.protocol === 'udp' ? 'udp' : 'tcp',
      room: device.room || '',
      status: 'unknown',
      lastSeen: null,
    };
    this.data.devices.push(record);
    this.save();
    return record;
  }

  updateDevice(id, patch) {
    const device = this.data.devices.find((d) => d.id === id);
    if (!device) return null;
    Object.assign(device, patch);
    this.save();
    return device;
  }

  removeDevice(id) {
    this.data.devices = this.data.devices.filter((d) => d.id !== id);
    delete this.data.mappings[id];
    Object.values(this.data.rooms || {}).forEach((room) => {
      const clean = (b) => { if (b && Array.isArray(b.steps)) b.steps = b.steps.filter((st) => st.deviceId !== id); };
      Object.values(room).forEach((v) => (Array.isArray(v) ? v.forEach(clean) : clean(v)));
    });
    this.save();
  }

  getMapping(deviceId) {
    return this.data.mappings[deviceId] || null;
  }

  setMapping(deviceId, mapping) {
    this.data.mappings[deviceId] = mapping;
    this.save();
    return mapping;
  }

  // Room names: those typed on devices plus ones created empty.
  listRooms() {
    const names = new Set(this.data.roomNames || []);
    this.data.devices.forEach((d) => { if (d.room && d.room.trim()) names.add(d.room.trim()); });
    Object.keys(this.data.rooms || {}).forEach((n) => names.add(n));
    return [...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }

  addRoom(name) {
    const n = String(name || '').trim().slice(0, 60);
    if (!n) return this.listRooms();
    this.data.roomNames = [...new Set([...(this.data.roomNames || []), n])];
    this.save();
    return this.listRooms();
  }

  getRoomControl(name) {
    return (this.data.rooms || {})[name] || null;
  }

  setRoomControl(name, mapping) {
    if (!this.data.rooms) this.data.rooms = {};
    this.data.rooms[name] = mapping;
    this.save();
    return mapping;
  }

  getSettings() {
    return this.data.settings;
  }

  setSettings(patch) {
    this.data.settings = { ...this.data.settings, ...patch };
    this.save();
    return this.data.settings;
  }
}

module.exports = { Store };
