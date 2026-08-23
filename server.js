const express = require('express');
const cors = require('cors');
const fs = require('fs');
const os = require('os');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { randomUUID } = require('crypto');
const { exec, spawn } = require('child_process');
const http = require('http');
const socketIO = require('socket.io');
require('dotenv').config();

process.on('uncaughtException', (err) => {
  console.error('[Server] Uncaught Exception:', err.message);
});
process.on('unhandledRejection', (reason) => {
  console.error('[Server] Unhandled Rejection:', reason);
});

const { createDemoDevice } = require('./demo-stream');

const app = express();
const server = http.createServer(app);
const io = socketIO(server, {
  cors: { origin: '*' },
  maxHttpBufferSize: 16 * 1024 * 1024
});

const { MongoClient } = require('mongodb');
const axios = require('axios');
const MONGODB_URI = process.env.MONGODB_URI;
let db = null;
let mongoCollection = null;

const PORT = parseInt(process.env.PORT || '5001', 10);
const JWT_SECRET = process.env.JWT_SECRET || 'remote-device-manager-secret';
const dataDir = path.join(__dirname, 'data');
const dataFile = path.join(dataDir, 'database.json');
const frontendDistDir = path.resolve(__dirname, '..', 'frontend', 'dist');
const frontendIndexPath = path.join(frontendDistDir, 'index.html');
const hasFrontendBuild = fs.existsSync(frontendDistDir);

app.use(cors());
app.use(express.json());

/** ---------- Seed data ---------- */
function migrateState(state) {
  let changed = false;
  // Add remoteControl permission to all users
  for (const user of state.users || []) {
    if (!user.permissions) {
      user.permissions = ['viewDashboard', 'manageDevices'];
      changed = true;
    } else if (!user.permissions.includes('remoteControl')) {
      user.permissions.push('remoteControl');
      changed = true;
    }
  }

  if (!state.settings) {
    state.settings = { organizationName: 'NexRemote', language: 'ไทย', timezone: 'Asia/Bangkok', streamQuality: 'balanced', maxFps: '30' };
    changed = true;
  }
  if (!state.sessions) {
    state.sessions = [];
    changed = true;
  }
  if (!state.auditLogs) {
    state.auditLogs = [];
    changed = true;
  }
  if (!state.blockedApps) {
    state.blockedApps = [
      { id: randomUUID(), name: 'Roblox', process: 'RobloxPlayerBeta.exe', active: true, addedBy: 'System', addedAt: new Date().toISOString() },
      { id: randomUUID(), name: 'Valorant', process: 'VALORANT-Win64-Shipping.exe', active: true, addedBy: 'System', addedAt: new Date().toISOString() },
      { id: randomUUID(), name: 'FiveM (GTA V)', process: 'FiveM_b2699_GTAProcess.exe', active: true, addedBy: 'System', addedAt: new Date().toISOString() },
      { id: randomUUID(), name: 'Minecraft', process: 'javaw.exe', active: true, addedBy: 'System', addedAt: new Date().toISOString() },
      { id: randomUUID(), name: 'League of Legends', process: 'League of Legends.exe', active: true, addedBy: 'System', addedAt: new Date().toISOString() },
      { id: randomUUID(), name: 'PUBG: BATTLEGROUNDS', process: 'TslGame.exe', active: true, addedBy: 'System', addedAt: new Date().toISOString() },
      { id: randomUUID(), name: 'Apex Legends', process: 'r5apex.exe', active: true, addedBy: 'System', addedAt: new Date().toISOString() },
      { id: randomUUID(), name: 'Counter-Strike 2', process: 'cs2.exe', active: true, addedBy: 'System', addedAt: new Date().toISOString() },
      { id: randomUUID(), name: 'Dota 2', process: 'dota2.exe', active: true, addedBy: 'System', addedAt: new Date().toISOString() }
    ];
    changed = true;
  } else {
    // Ensure all existing blockedApps have active property
    for (const app of state.blockedApps) {
      if (app.active === undefined) {
        app.active = true;
        changed = true;
      }
    }
    
    // Seed missing popular games
    const popularGames = [
      { name: 'Roblox', process: 'RobloxPlayerBeta.exe' },
      { name: 'Valorant', process: 'VALORANT-Win64-Shipping.exe' },
      { name: 'FiveM (GTA V)', process: 'FiveM_b2699_GTAProcess.exe' },
      { name: 'Minecraft', process: 'javaw.exe' },
      { name: 'League of Legends', process: 'League of Legends.exe' },
      { name: 'PUBG: BATTLEGROUNDS', process: 'TslGame.exe' },
      { name: 'Apex Legends', process: 'r5apex.exe' },
      { name: 'Counter-Strike 2', process: 'cs2.exe' },
      { name: 'Dota 2', process: 'dota2.exe' }
    ];
    
    for (const game of popularGames) {
      if (!state.blockedApps.find(a => a.process.toLowerCase() === game.process.toLowerCase())) {
        state.blockedApps.push({
          id: randomUUID(),
          name: game.name,
          process: game.process,
          active: true,
          addedBy: 'System',
          addedAt: new Date().toISOString()
        });
        changed = true;
      }
    }
  }
  return changed;
}

async function initMongoDB() {
  if (!MONGODB_URI) return false;
  try {
    const client = new MongoClient(MONGODB_URI);
    await client.connect();
    db = client.db();
    mongoCollection = db.collection('state');
    const doc = await mongoCollection.findOne({ _id: 'global' });
    if (doc && doc.data) {
      memoryState = doc.data;
    }
    console.log('[Server] Connected to MongoDB Atlas');
    return true;
  } catch (err) {
    console.error('[Server] MongoDB Connection Error:', err.message);
    return false;
  }
}

async function ensureState() {
  await initMongoDB();
  let state = memoryState;
  
  if (!state && !MONGODB_URI) {
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    try {
      if (fs.existsSync(dataFile)) {
        state = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
      }
    } catch (e) {}
  }
  
  if (!state || !state.users) {
    const initialState = {
      users: [
        {
          id: 'user-owner-1',
          fullName: 'ผู้ดูแลระบบสูงสุด',
          email: 'admin',
          password: bcrypt.hashSync('12345', 10),
          role: 'owner',
          status: 'active',
          createdAt: new Date().toISOString(),
          lastLogin: null,
          permissions: ['viewDashboard', 'manageDevices', 'manageUsers', 'manageSystem', 'remoteControl']
        }
      ],
      devices: [],
      sessions: [],
      auditLogs: [],
      notifications: [],
      settings: {
        organizationName: 'NexRemote',
        logoUrl: '',
        language: 'ไทย',
        timezone: 'Asia/Bangkok',
        smtp: '',
        backup: 'Daily at 02:00',
        streamQuality: 'balanced',
        maxFps: '30'
      },
      blockedApps: []
    };
    memoryState = initialState;
    migrateState(memoryState);
    writeState(memoryState);
  } else {
    memoryState = state;
    if (migrateState(memoryState)) {
      writeState(memoryState);
    }
  }
}

let memoryState = null;
let saveDebounceTimer = null;

function readState() {
  if (memoryState) return memoryState;
  return { users: [], devices: [], groups: [], auditLogs: [], notifications: [], settings: {}, sessions: [], blockedApps: [] };
}

function writeState(state) {
  memoryState = state;
  if (saveDebounceTimer) return;
  saveDebounceTimer = setTimeout(async () => {
    saveDebounceTimer = null;
    if (mongoCollection) {
      try {
        await mongoCollection.updateOne({ _id: 'global' }, { $set: { data: memoryState } }, { upsert: true });
      } catch (err) {
        console.error('[Server] Error writing to MongoDB:', err.message);
      }
    } else {
      try {
        if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(dataFile, JSON.stringify(memoryState, null, 2));
      } catch (err) {
        console.error('[Server] Warning: Could not write database.json:', err.message);
      }
    }
  }, 1000);
}

/** ---------- Auth ---------- */
function signToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, permissions: user.permissions },
    JWT_SECRET,
    { expiresIn: '8h' }
  );
}

function authenticateToken(req, res, next) {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'กรุณาเข้าสู่ระบบก่อนใช้งาน' });
  jwt.verify(token, JWT_SECRET, (err, payload) => {
    if (err) return res.status(403).json({ message: 'Token ไม่ถูกต้องหรือหมดอายุ' });
    req.user = payload;
    next();
  });
}

function getAutoStartStatus(callback) {
  if (process.platform !== 'win32') {
    return callback(null, { enabled: false, command: null });
  }

  exec('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v NexRemoteAgent', { shell: true }, (err, stdout) => {
    if (err) return callback(null, { enabled: false, command: null });
    const match = stdout.match(/NexRemoteAgent\s+REG_SZ\s+(.*)/i);
    return callback(null, { enabled: !!match, command: match?.[1]?.trim() || null });
  });
}

function setAutoStart(enabled, callback) {
  if (process.platform !== 'win32') {
    return callback(new Error('Auto-start supported only on Windows'));
  }

  const command = `\"${process.execPath}\" \"${path.join(__dirname, '..', 'agent', 'index.js')}\" --background --silent`;
  const regCommand = enabled
    ? `reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v NexRemoteAgent /t REG_SZ /d "${command}" /f`
    : `reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v NexRemoteAgent /f`;

  exec(regCommand, { shell: true }, (err, stdout, stderr) => {
    if (err) return callback(err);
    callback(null);
  });
}

const agentScriptPath = path.join(__dirname, '..', 'agent', 'index.js');
const agentPidPath = path.join(__dirname, '..', 'agent', 'agent.pid');

function parseProcessIds(output) {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((pid) => Number(pid))
    .filter((pid) => Number.isFinite(pid));
}

function findAgentPids(callback) {
  if (process.platform === 'win32') {
    const cmd = `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'agent[\\\\/]index\\.js' -or $_.CommandLine -match 'electron\\.js' } | Select-Object -ExpandProperty ProcessId"`;
    exec(cmd, { shell: true }, (err, stdout) => {
      if (err) return callback(null, []);
      return callback(null, parseProcessIds(stdout));
    });
    return;
  }

  const cmd = `ps -eo pid,command | grep -E 'node .*agent/index\.js|electron.*electron\.js' | grep -v grep | awk '{print $1}'`;
  exec(cmd, { shell: true }, (err, stdout) => {
    if (err) return callback(null, []);
    return callback(null, parseProcessIds(stdout));
  });
}

function isAgentRunning(callback) {
  // First check if any agent is currently connected via Socket.io
  if (agentSockets.size > 0) {
    return callback(null, true, []);
  }

  findAgentPids((err, pids) => {
    callback(null, pids.length > 0, pids);
  });
}

function startAgent(callback) {
  isAgentRunning((err, running) => {
    if (running) return callback(null, false);

    const batPath = path.join(__dirname, '..', 'agent', 'start-agent.bat');
    if (process.platform === 'win32' && fs.existsSync(batPath)) {
      exec(`"${batPath}"`, { shell: true }, (error) => {
        if (error) console.error('Start agent error:', error.message);
      });
      return callback(null, true);
    }

    const child = spawn(process.execPath, [agentScriptPath, '--silent'], {
      detached: true,
      stdio: 'ignore',
      env: process.env
    });
    child.unref();

    try {
      fs.writeFileSync(agentPidPath, String(child.pid));
    } catch (e) {
      // ignore write failure
    }
    callback(null, true);
  });
}

function stopAgent(callback) {
  // If agent is connected via socket, notify it to disconnect
  for (const [deviceId, socket] of agentSockets.entries()) {
    try {
      socket.emit('agent:shutdown');
    } catch (e) {}
  }

  findAgentPids((err, pids) => {
    if (!pids.length && agentSockets.size === 0) return callback(null, false);

    let errors = [];
    let remaining = pids.length;

    if (remaining === 0) {
      return callback(null, true);
    }

    pids.forEach((pid) => {
      try {
        if (process.platform === 'win32') {
          exec(`taskkill /F /PID ${pid}`, () => {});
        } else {
          process.kill(pid, 'SIGTERM');
        }
      } catch (e) {
        errors.push(e);
      }
      remaining -= 1;
      if (remaining === 0) {
        try {
          if (fs.existsSync(agentPidPath)) fs.unlinkSync(agentPidPath);
        } catch (e) {}
        return callback(null, true);
      }
    });
  });
}

function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.user || !req.user.permissions.includes(permission)) {
      return res.status(403).json({ message: 'คุณไม่มีสิทธิ์ในการดำเนินการนี้' });
    }
    next();
  };
}

function addAuditLog(state, userEmail, action, ip, result) {
  state.auditLogs.unshift({
    id: `audit-${randomUUID()}`,
    user: userEmail,
    action,
    time: new Date().toISOString(),
    ip,
    result
  });
}

/** ---------- Demo devices ---------- */
const demoSessions = new Map(); // deviceId -> { viewers: Set<socketId>, timer }
const agentSockets = new Map(); // deviceId -> socket

function demoSessionFor(deviceId) {
  return demoSessions.get(deviceId) || null;
}

function registerAgentSocket(deviceId, socket) {
  agentSockets.set(deviceId, socket);
  socket.isAgent = true;
  socket.agentDeviceId = deviceId;
}

function unregisterAgentSocket(deviceId) {
  agentSockets.delete(deviceId);
}

function getAgentSocket(deviceId) {
  return agentSockets.get(deviceId);
}

function setDeviceOnline(deviceId, systemInfo, socketAddress) {
  const state = readState();
  let device = state.devices.find((d) => d.id === deviceId);
  const now = new Date().toISOString();

  if (!device) {
    device = {
      id: deviceId,
      name: systemInfo.hostname || `Device-${deviceId.slice(0, 8)}`,
      code: `AGT-${deviceId.slice(0, 8).toUpperCase()}`,
      os: systemInfo.platform || 'Unknown',
      version: systemInfo.release || '',
      ipAddress: socketAddress || 'unknown',
      macAddress: systemInfo.macAddress || 'Unknown',
      cpu: systemInfo.cpuModel || 'Unknown',
      ram: `${systemInfo.totalMemory || 0} GB`,
      disk: '',
      status: 'online',
      lastSeen: now,
      owner: 'agent@remote',
      isDemo: false
    };
    state.devices.push(device);
  } else {
    device = Object.assign(device, {
      name: systemInfo.hostname || device.name,
      os: systemInfo.platform || device.os,
      version: systemInfo.release || device.version,
      ipAddress: socketAddress || device.ipAddress,
      macAddress: systemInfo.macAddress || device.macAddress || 'Unknown',
      cpu: systemInfo.cpuModel || device.cpu,
      ram: `${systemInfo.totalMemory || 0} GB`,
      status: 'online',
      lastSeen: now
    });
  }

  writeState(state);
  return device;
}

function setDeviceOffline(deviceId) {
  const state = readState();
  const device = state.devices.find((d) => d.id === deviceId);
  if (!device) return null;
  device.status = 'offline';
  device.lastSeen = new Date().toISOString();
  writeState(state);
  return device;
}

function startDemoStream(device, socket) {
  const demo = createDemoDevice(device.demoSeed || 1);
  const session = demoSessionFor(device.id);

  if (session) {
    session.viewers.add(socket.id);
    return;
  }

  const viewers = new Set([socket.id]);
  demoSessions.set(device.id, { viewers, demo, timer: null });

  const timer = setInterval(() => {
    const current = demoSessions.get(device.id);
    if (!current || current.viewers.size === 0) {
      clearInterval(timer);
      demoSessions.delete(device.id);
      return;
    }
    const payload = current.demo.frame();
    for (const sid of current.viewers) {
      io.to(sid).emit('screen:frame', { deviceId: device.id, frame: payload.frame, stats: payload.stats });
    }
  }, 1000 / 15);

  demoSessions.get(device.id).timer = timer;
}

function stopDemoStream(deviceId, socket) {
  const session = demoSessions.get(deviceId);
  if (!session) return;
  session.viewers.delete(socket.id);
  if (session.viewers.size === 0 && session.timer) {
    clearInterval(session.timer);
    demoSessions.delete(deviceId);
  }
}

/** ---------- REST API ---------- */
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'NexRemote API is running', demoDevices: [...demoSessions.keys()] });
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body;
  const state = readState();
  const user = state.users.find((u) => u.email === (email || '').trim());
  if (!user || !bcrypt.compareSync(password || '', user.password)) {
    return res.status(401).json({ message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
  }
  if (user.status !== 'active') {
    return res.status(403).json({ message: 'ผู้ใช้นี้ถูกปิดใช้งาน' });
  }
  user.lastLogin = new Date().toISOString();
  addAuditLog(state, user.email, 'Login', req.ip, 'success');
  writeState(state);
  const safeUser = { id: user.id, fullName: user.fullName, email: user.email, role: user.role, status: user.status, permissions: user.permissions };
  res.json({ user: safeUser, token: signToken(user) });
});

app.get('/api/auth/me', authenticateToken, (req, res) => {
  const state = readState();
  const user = state.users.find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ message: 'ไม่พบผู้ใช้งาน' });
  res.json({ user: { id: user.id, fullName: user.fullName, email: user.email, role: user.role, status: user.status, permissions: user.permissions } });
});

app.get('/api/dashboard', authenticateToken, (req, res) => {
  const state = readState();
  const online = state.devices.filter((d) => d.status === 'online').length;
  res.json({
    onlineDevices: online,
    offlineDevices: state.devices.length - online,
    totalUsers: state.users.length,
    totalDevices: state.devices.length,
    activeSessions: demoSessions.size,
    recentActivity: state.auditLogs.slice(0, 5)
  });
});

app.get('/api/devices', authenticateToken, (req, res) => {
  const state = readState();
  const devices = state.devices.map((d) => ({
    ...d,
    isOnline: d.status === 'online',
    hasSession: demoSessions.has(d.id)
  }));
  res.json(devices);
});

app.post('/api/devices/:id/remote-start', authenticateToken, requirePermission('remoteControl'), (req, res) => {
  const state = readState();
  const device = state.devices.find((d) => d.id === req.params.id);
  if (!device) return res.status(404).json({ message: 'ไม่พบเครื่อง' });
  const sessionId = randomUUID();
  const session = {
    id: sessionId,
    deviceId: device.id,
    userId: req.user.id,
    startTime: new Date().toISOString(),
    status: 'active'
  };
  state.sessions.push(session);
  addAuditLog(state, req.user.email, `Remote session start: ${device.name}`, req.ip, 'success');
  writeState(state);

  const agentSocket = getAgentSocket(device.id);
  if (agentSocket) {
    agentSocket.emit('remote:start', { sessionId });
  }

  res.json({ sessionId, deviceId: device.id });
});

app.post('/api/devices/:id/remote-end', authenticateToken, requirePermission('remoteControl'), (req, res) => {
  const state = readState();
  const device = state.devices.find((d) => d.id === req.params.id);
  if (!device) return res.status(404).json({ message: 'ไม่พบเครื่อง' });

  const session = state.sessions.find((s) => s.deviceId === device.id && s.status === 'active');
  if (session) {
    session.status = 'ended';
    session.endTime = new Date().toISOString();
  }

  addAuditLog(state, req.user.email, `Remote session end: ${device.name}`, req.ip, 'success');
  writeState(state);

  const agentSocket = getAgentSocket(device.id);
  if (agentSocket) {
    agentSocket.emit('remote:end');
  }

  res.json({ message: `หยุดเซสชันของ ${device.name} แล้ว` });
});

app.delete('/api/devices/:id', authenticateToken, requirePermission('manageSystem'), (req, res) => {
  const state = readState();
  const deviceIndex = state.devices.findIndex((d) => d.id === req.params.id);
  if (deviceIndex === -1) return res.status(404).json({ message: 'ไม่พบเครื่อง' });
  const deleted = state.devices.splice(deviceIndex, 1)[0];
  addAuditLog(state, req.user.email, `Delete device: ${deleted.name}`, req.ip, 'success');
  writeState(state);
  res.json({ message: `ลบเครื่อง ${deleted.name} เรียบร้อย` });
});

app.get('/api/agent/autostart', authenticateToken, requirePermission('manageSystem'), (req, res) => {
  getAutoStartStatus((err, status) => {
    if (err) return res.status(500).json({ message: 'ไม่สามารถตรวจสอบสถานะ Auto-start ได้' });
    res.json(status);
  });
});

app.post('/api/agent/autostart', authenticateToken, requirePermission('manageSystem'), (req, res) => {
  setAutoStart(true, (err) => {
    if (err) return res.status(500).json({ message: 'ไม่สามารถติดตั้ง Auto-start ได้' });
    res.json({ message: 'ติดตั้ง Auto-start เรียบร้อยแล้ว' });
  });
});

app.delete('/api/agent/autostart', authenticateToken, requirePermission('manageSystem'), (req, res) => {
  setAutoStart(false, (err) => {
    if (err) return res.status(500).json({ message: 'ไม่สามารถยกเลิก Auto-start ได้' });
    res.json({ message: 'ยกเลิก Auto-start เรียบร้อยแล้ว' });
  });
});

app.get('/api/agent/status', authenticateToken, requirePermission('manageSystem'), (req, res) => {
  isAgentRunning((err, running) => {
    if (err) return res.status(500).json({ message: 'ไม่สามารถตรวจสอบสถานะ Agent ได้' });
    res.json({ running });
  });
});

app.post('/api/agent/start', authenticateToken, requirePermission('manageSystem'), (req, res) => {
  startAgent((err, started) => {
    if (err) return res.status(500).json({ message: 'ไม่สามารถเริ่ม Agent ได้' });
    if (!started) return res.json({ message: 'Agent กำลังทำงานอยู่แล้ว' });
    res.json({ message: 'เริ่ม Agent เรียบร้อยแล้ว' });
  });
});

app.post('/api/agent/stop', authenticateToken, requirePermission('manageSystem'), (req, res) => {
  stopAgent((err, stopped) => {
    if (err) return res.status(500).json({ message: 'ไม่สามารถหยุด Agent ได้' });
    if (!stopped) return res.json({ message: 'Agent ไม่ได้ทำงานอยู่' });
    res.json({ message: 'หยุด Agent เรียบร้อยแล้ว' });
  });
});

app.get('/api/blocked-apps', authenticateToken, (req, res) => {
  const state = readState();
  res.json(state.blockedApps || []);
});

app.post('/api/blocked-apps', authenticateToken, requirePermission('manageSystem'), (req, res) => {
  const state = readState();
  const { name, process } = req.body;
  
  if (!name || !process) {
    return res.status(400).json({ message: 'กรุณาระบุชื่อและชื่อโปรเซส' });
  }
  
  if (!state.blockedApps) state.blockedApps = [];
  
  if (state.blockedApps.find(a => a.process.toLowerCase() === process.toLowerCase())) {
    return res.status(400).json({ message: 'โปรเซสนี้ถูกบล็อกอยู่แล้ว' });
  }
  
  const newApp = {
    id: randomUUID(),
    name,
    process: process.endsWith('.exe') ? process : `${process}.exe`,
    active: true,
    addedBy: req.user.email,
    addedAt: new Date().toISOString()
  };
  
  state.blockedApps.push(newApp);
  addAuditLog(state, req.user.email, `Blocked app: ${newApp.name} (${newApp.process})`, req.ip, 'success');
  writeState(state);
  
  io.emit('server:blocked_apps_updated', state.blockedApps);
  
  res.json(newApp);
});

app.put('/api/blocked-apps/:id/toggle', authenticateToken, requirePermission('manageSystem'), (req, res) => {
  const state = readState();
  if (!state.blockedApps) state.blockedApps = [];
  
  const app = state.blockedApps.find(a => a.id === req.params.id);
  if (!app) {
    return res.status(404).json({ message: 'ไม่พบข้อมูล' });
  }
  
  app.active = !app.active;
  addAuditLog(state, req.user.email, `Toggled blocked app ${app.name} to ${app.active ? 'blocked' : 'allowed'}`, req.ip, 'success');
  writeState(state);
  
  io.emit('server:blocked_apps_updated', state.blockedApps);
  
  res.json(app);
});

app.delete('/api/blocked-apps/:id', authenticateToken, requirePermission('manageSystem'), (req, res) => {
  const state = readState();
  if (!state.blockedApps) state.blockedApps = [];
  
  const index = state.blockedApps.findIndex(a => a.id === req.params.id);
  if (index === -1) {
    return res.status(404).json({ message: 'ไม่พบข้อมูล' });
  }
  
  const removed = state.blockedApps.splice(index, 1)[0];
  addAuditLog(state, req.user.email, `Unblocked app: ${removed.name} (${removed.process})`, req.ip, 'success');
  writeState(state);
  
  io.emit('server:blocked_apps_updated', state.blockedApps);
  
  res.json({ message: 'ยกเลิกการบล็อกเรียบร้อยแล้ว' });
});

// ============ Uninstall Token System ============
const uninstallTokens = new Map(); // token -> { createdAt, createdBy, used }

app.post('/api/uninstall-token', authenticateToken, requirePermission('manageSystem'), (req, res) => {
  // Generate a 6-digit token
  const token = Math.random().toString().slice(2, 8);
  uninstallTokens.set(token, {
    createdAt: Date.now(),
    createdBy: req.user.email,
    used: false
  });
  
  // Auto-expire after 1 hour
  setTimeout(() => uninstallTokens.delete(token), 60 * 60 * 1000);
  
  const state = readState();
  addAuditLog(state, req.user.email, 'Generated uninstall token', req.ip, 'success');
  writeState(state);
  
  res.json({ token, expiresIn: '1 ชั่วโมง' });
});

app.post('/api/verify-uninstall-token', (req, res) => {
  const { token } = req.body;
  if (!token) return res.status(400).json({ valid: false, message: 'กรุณาระบุโทเค็น' });
  
  const entry = uninstallTokens.get(token);
  if (!entry) {
    return res.status(401).json({ valid: false, message: 'โทเค็นไม่ถูกต้องหรือหมดอายุ' });
  }
  if (entry.used) {
    return res.status(401).json({ valid: false, message: 'โทเค็นนี้ถูกใช้ไปแล้ว' });
  }
  if (Date.now() - entry.createdAt > 60 * 60 * 1000) {
    uninstallTokens.delete(token);
    return res.status(401).json({ valid: false, message: 'โทเค็นหมดอายุแล้ว' });
  }
  
  // Mark as used
  entry.used = true;
  
  res.json({ valid: true, message: 'โทเค็นถูกต้อง อนุญาตให้ถอนการติดตั้ง' });
});

app.get('/api/download/uninstaller', authenticateToken, requirePermission('manageSystem'), (req, res) => {
  const serverUrl = `http://${req.headers.host || 'localhost:5001'}`;
  const batContent = `@echo off
chcp 65001 >nul
title NexRemote - Secure Uninstaller
echo.
echo ╔══════════════════════════════════════════════╗
echo ║   NexRemote Agent - Secure Uninstaller       ║
echo ║   Token Required from Admin Panel            ║
echo ╚══════════════════════════════════════════════╝
echo.
set /p TOKEN="กรุณาใส่โทเค็นจาก Admin: "
echo.
echo กำลังตรวจสอบโทเค็น...
echo.

curl -s -X POST "${serverUrl}/api/verify-uninstall-token" -H "Content-Type: application/json" -d "{\\"token\\":\\"%TOKEN%\\"}" > "%TEMP%\\uninstall_result.txt" 2>nul

findstr /C:"true" "%TEMP%\\uninstall_result.txt" >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
  echo.
  echo ❌ โทเค็นไม่ถูกต้อง ไม่สามารถถอนการติดตั้งได้
  echo    กรุณาขอโทเค็นใหม่จาก Admin
  del /f /q "%TEMP%\\uninstall_result.txt" >nul 2>nul
  pause
  exit /b 1
)

del /f /q "%TEMP%\\uninstall_result.txt" >nul 2>nul

echo ✅ โทเค็นถูกต้อง! กำลังถอนการติดตั้ง Agent...
echo.

:: Show GUI message
echo MsgBox "กำลังถอนการติดตั้ง NexRemote Agent กรุณารอสักครู่...", 64, "NexRemote Uninstaller" > "%TEMP%\\uninstall_msg.vbs"
start "" wscript.exe "%TEMP%\\uninstall_msg.vbs"

:: Kill Agent processes
taskkill /F /FI "IMAGENAME eq electron.exe" >nul 2>&1
taskkill /F /FI "IMAGENAME eq wscript.exe" >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'agent.*index\\\\.js' -or $_.CommandLine -match 'npm.*start:tray' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1

:: Remove from startup
reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v NexRemoteAgent /f >nul 2>&1
reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "Remote Device Manager Agent" /f >nul 2>&1

:: Clean temp files
del /f /q "%TEMP%\\nexremote_capture.*" >nul 2>&1
del /f /q "%TEMP%\\uninstall_msg.vbs" >nul 2>&1

:: Attempt to delete the Agent directory if this was run from outside it
set "AGENT_DIR=%APPDATA%\\NexRemoteAgent"
if exist "%AGENT_DIR%" (
  rmdir /s /q "%AGENT_DIR%" >nul 2>&1
)

echo.
echo ✅ ถอนการติดตั้ง Agent เรียบร้อยแล้ว!
echo.

:: Show completion GUI message
echo MsgBox "ถอนการติดตั้ง Agent เรียบร้อยแล้ว!", 64, "NexRemote Uninstaller" > "%TEMP%\\uninstall_done.vbs"
start "" wscript.exe "%TEMP%\\uninstall_done.vbs"

pause
exit
`;
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', 'attachment; filename="NexRemote-Uninstaller.bat"');
  res.send(batContent);
});

// Removed duplicate download route

app.post('/api/devices/:id/command', authenticateToken, requirePermission('remoteControl'), (req, res) => {
  const { command, args } = req.body;
  const state = readState();
  const device = state.devices.find((d) => d.id === req.params.id);
  if (!device) return res.status(404).json({ message: 'ไม่พบเครื่อง' });

  const agentSocket = getAgentSocket(device.id);
  if (agentSocket) {
    agentSocket.timeout(10000).emit('command:execute', { command, args }, (err, result) => {
      if (err) {
        return res.status(504).json({ message: 'อุปกรณ์ไม่ตอบสนอง' });
      }
      addAuditLog(state, req.user.email, `Command ${command} on ${device.name}`, req.ip, result?.success ? 'success' : 'failed');
      writeState(state);
      res.json({ commandId: randomUUID(), result });
    });
    return;
  }

  const result = handleSimulatedCommand(command, args, device);
  addAuditLog(state, req.user.email, `Command ${command} on ${device.name}`, req.ip, result.success ? 'success' : 'failed');
  writeState(state);
  res.json({ commandId: randomUUID(), result });
});

function handleSimulatedCommand(command, args, device) {
  const demo = {
    shutdown: { success: true, stdout: `[Demo] ${device.name}: shutdown scheduled in 30s (simulated — no real action)` },
    restart: { success: true, stdout: `[Demo] ${device.name}: restart scheduled in 30s (simulated)` },
    lock: { success: true, stdout: `[Demo] ${device.name}: screen locked (simulated)` },
    sleep: { success: true, stdout: `[Demo] ${device.name}: entering sleep (simulated)` },
    'open-app': { success: true, stdout: `[Demo] ${device.name}: launching "${args?.name || 'app'}" (simulated)` },
    'get-system-info': {
      success: true,
      stdout: `Hostname: ${device.name}\nOS: ${device.os}\nIP: ${device.ipAddress}\nCPU: ${device.cpu}\nRAM: ${device.ram}\nDemo mode: active`
    }
  };
  return demo[command] || { success: true, stdout: `[Demo] ${device.name}: executed "${command}" (simulated)` };
}

const multer = require('multer');
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const safeName = `${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    cb(null, safeName);
  }
});
const upload = multer({ storage, limits: { fileSize: 100 * 1024 * 1024 } });

app.post('/api/file/upload', authenticateToken, upload.single('file'), (req, res) => {
  const { deviceId } = req.body;
  if (!deviceId) return res.status(400).json({ message: 'ต้องระบุ deviceId' });
  if (!req.file) return res.status(400).json({ message: 'ไม่พบไฟล์ที่อัปโหลด' });

  const state = readState();
  addAuditLog(state, req.user.email, `File upload: ${req.file.originalname} to ${deviceId}`, req.ip, 'success');
  writeState(state);

  const fileData = fs.readFileSync(req.file.path);
  io.to(deviceId).emit('file:receive', {
    filename: req.file.originalname,
    data: fileData
  });

  try { fs.unlinkSync(req.file.path); } catch(e) {} // Clean up server temp file

  res.json({
    message: `ส่งไฟล์ "${req.file.originalname}" ไปยังเครื่องเป้าหมายสำเร็จ`,
    filename: req.file.originalname,
    size: req.file.size
  });
});

app.get('/api/audit-logs', authenticateToken, (req, res) => {
  const state = readState();
  res.json(state.auditLogs);
});

app.get('/api/settings', authenticateToken, (req, res) => {
  const state = readState();
  res.json(state.settings);
});

app.put('/api/settings', authenticateToken, requirePermission('manageSystem'), (req, res) => {
  const state = readState();
  state.settings = { ...state.settings, ...req.body };
  addAuditLog(state, req.user.email, 'Update settings', req.ip, 'success');
  writeState(state);
  res.json(state.settings);
});

/** ---------- Client & Agent Downloads ---------- */
const downloadsDir = path.join(__dirname, 'downloads');
if (!fs.existsSync(downloadsDir)) fs.mkdirSync(downloadsDir, { recursive: true });

// Download Windows Agent Zip via Proxy
app.get(['/api/agent/download', '/api/agent/download-windows'], async (req, res) => {
  if (process.env.AGENT_URL) {
    try {
      const response = await axios({
        method: 'GET',
        url: process.env.AGENT_URL,
        responseType: 'stream'
      });
      res.setHeader('Content-Type', 'application/x-msdownload');
      res.setHeader('Content-Disposition', 'attachment; filename="NexRemote-Windows-Agent.zip"');
      return response.data.pipe(res);
    } catch (err) {
      console.error('[Server] Failed to proxy agent download:', err.message);
      return res.status(500).json({ message: 'Failed to proxy agent download from Google Drive' });
    }
  }
  const exePath = path.join(downloadsDir, 'RemoteAgent Setup 1.0.0.exe');
  if (fs.existsSync(exePath)) {
    return res.download(exePath, 'NexRemote-Windows-Agent.exe');
  }
  res.status(404).json({ message: 'Windows agent package not found (Set AGENT_URL env variable)' });
});

// Download Admin Controller
app.get('/api/agent/download-admin', (req, res) => {
  const adminPath = path.join(downloadsDir, 'Remots-Admin-Setup.exe');
  if (fs.existsSync(adminPath)) {
    return res.download(adminPath, 'Remots-Admin-Setup.exe');
  }
  res.status(404).json({ message: 'Admin app package not found' });
});

// Download Android APK
app.get('/api/agent/download-apk', (req, res) => {
  const apkPath = path.join(downloadsDir, 'NexRemote-Mobile.apk');
  if (fs.existsSync(apkPath)) {
    return res.download(apkPath, 'NexRemote-Mobile.apk');
  }
  res.status(404).json({ message: 'Android APK package not found' });
});

app.use('/downloads', express.static(downloadsDir));

/** ---------- Socket.io ---------- */
io.on('connection', (socket) => {
  socket.on('agent:register', (data) => {
    const { deviceId, pairingCode, systemInfo } = data || {};
    if (!deviceId) return socket.emit('agent:registered', { success: false, message: 'deviceId required' });

    registerAgentSocket(deviceId, socket);
    const socketAddress = socket.handshake.address;
    setDeviceOnline(deviceId, systemInfo || {}, socketAddress);

    socket.emit('agent:registered', { success: true, message: 'Agent registered' });
    
    // Sync blocklist to agent immediately
    const state = readState();
    if (state.blockedApps) {
      socket.emit('server:blocked_apps_updated', state.blockedApps);
    }
  });

  socket.on('agent:heartbeat', (data) => {
    const { deviceId, systemInfo } = data || {};
    if (!deviceId) return;
    const agentSocket = getAgentSocket(deviceId);
    if (!agentSocket || agentSocket.id !== socket.id) return;
    setDeviceOnline(deviceId, systemInfo || {}, socket.handshake.address);
  });

  socket.on('viewer:join', (data) => {
    const { deviceId, startStream } = data || {};
    if (!deviceId) return;
    const state = readState();
    const device = state.devices.find((d) => d.id === deviceId);
    if (!device) return;

    socket.join(`device:${deviceId}`);

    if (device.isDemo) {
      startDemoStream(device, socket);
      return;
    }

    const agentSocket = getAgentSocket(deviceId);
    if (agentSocket) {
      let activeSession = state.sessions.find((s) => s.deviceId === deviceId && s.status === 'active');
      if (!activeSession) {
        activeSession = {
          id: randomUUID(),
          deviceId: device.id,
          userId: 'viewer',
          startTime: new Date().toISOString(),
          status: 'active'
        };
        state.sessions.push(activeSession);
        writeState(state);
      }
      agentSocket.emit('remote:start', { sessionId: activeSession.id });
    }
  });

  socket.on('viewer:leave', (data) => {
    const { deviceId } = data || {};
    if (!deviceId) return;
    const state = readState();
    const device = state.devices.find((d) => d.id === deviceId);
    if (device && device.isDemo) {
      stopDemoStream(deviceId, socket);
    }
    socket.leave(`device:${deviceId}`);

    if (device && !device.isDemo) {
      const agentSocket = getAgentSocket(deviceId);
      if (agentSocket) {
        agentSocket.emit('remote:end');
      }
    }
  });

  socket.on('remote:input', (data) => {
    const { deviceId } = data || {};
    if (!deviceId) return;
    const state = readState();
    const device = state.devices.find((d) => d.id === deviceId);
    if (!device) return;

    if (device.isDemo) {
      return;
    }

    const agentSocket = getAgentSocket(deviceId);
    if (agentSocket) {
      agentSocket.emit('remote:input', data);
    }
  });

  socket.on('file:list', (data, callback) => {
    const { deviceId } = data || {};
    if (!deviceId) return callback?.({ success: false, error: 'No device ID' });
    
    const agentSocket = getAgentSocket(deviceId);
    if (agentSocket) {
      agentSocket.emit('file:list', data, callback);
    } else {
      callback?.({ success: false, error: 'Agent not connected' });
    }
  });

  socket.on('file:read', (data, callback) => {
    const { deviceId } = data || {};
    if (!deviceId) return callback?.({ success: false, error: 'No device ID' });
    
    const agentSocket = getAgentSocket(deviceId);
    if (agentSocket) {
      agentSocket.emit('file:read', data, callback);
    } else {
      callback?.({ success: false, error: 'Agent not connected' });
    }
  });

  socket.on('mobile:file_response', (data) => {
    const { deviceId } = data || {};
    if (!deviceId) return;
    io.to(`device:${deviceId}`).emit('mobile:file_response', data);
  });

  socket.on('screen:frame', (data) => {
    const { deviceId, frame, stats } = data || {};
    if (!deviceId || !frame) return;

    if (stats && stats.isCamera) {
      io.to(`device:${deviceId}`).emit('camera:frame', { frame, stats });
    } else {
      io.to(`device:${deviceId}`).emit('screen:frame', { frame, stats });
    }
  });

  socket.on('agent:audio_chunk', (data) => {
    const { deviceId, chunk } = data || {};
    if (!deviceId || !chunk) return;
    io.to(`device:${deviceId}`).emit('agent:audio_chunk', { chunk });
  });

  socket.on('viewer:audio_chunk', (data) => {
    const { deviceId, chunk } = data || {};
    if (!deviceId || !chunk) return;
    const agentSocket = getAgentSocket(deviceId);
    if (agentSocket) {
      agentSocket.emit('viewer:audio_chunk', { chunk });
    }
  });

  socket.on('command:result', (data) => {
    const { deviceId, result } = data || {};
    if (!deviceId) return;
    io.to(`device:${deviceId}`).emit('command:result', result);
  });

  socket.on('disconnect', () => {
    if (socket.isAgent && socket.agentDeviceId) {
      const deviceId = socket.agentDeviceId;
      unregisterAgentSocket(deviceId);
      setDeviceOffline(deviceId);
    }

    for (const [deviceId, session] of demoSessions.entries()) {
      if (session.viewers.has(socket.id)) {
        stopDemoStream(deviceId, socket);
      }
    }
  });
});

if (hasFrontendBuild) {
  app.use(express.static(frontendDistDir, { index: false }));
}

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io') || path.extname(req.path)) {
    return next();
  }

  if (!hasFrontendBuild || !fs.existsSync(frontendIndexPath)) {
    return res.status(404).send('Frontend build not found');
  }

  res.sendFile(frontendIndexPath, (err) => {
    if (err) {
      res.status(err.statusCode || 500).send(err.message);
    }
  });
});

/** ---------- Start ---------- */
function startServer(port, maxPort = port + 10) {
  ensureState().then(() => {
    server.listen(port)
      .on('listening', () => {
      const state = readState();
      console.log(`\n🖥️  NexRemote Server running on port ${port}`);
      console.log(`🔌 API: http://localhost:${port}/api/health`);
      console.log(`📡 Socket.io real-time ready`);
      console.log(`🧪 Demo devices: ${state.devices.filter((d) => d.isDemo).map((d) => d.name).join(', ') || 'none'}\n`);
    })
    .on('error', (err) => {
      if (err.code === 'EADDRINUSE' && port < maxPort) {
        console.warn(`Port ${port} is already in use. Trying port ${port + 1}...`);
        startServer(port + 1, maxPort);
        return;
      }
      console.error('Server failed to start:', err);
      process.exit(1);
    });
  });
}

startServer(PORT);

module.exports = { server, io };
