const WebSocket = require('ws');
const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

// Initialize Express app
const app = express();
const PORT = process.env.PORT || 3000;

// Create database if it doesn't exist
const db = new sqlite3.Database('./database.db', (err) => {
    if (err) {
        console.error('Error opening database:', err.message);
    } else {
        console.log('Connected to SQLite database.');
        
        // Create tables if they don't exist
        db.run(`CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            ip_address TEXT NOT NULL,
            joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            last_seen DATETIME DEFAULT CURRENT_TIMESTAMP
        )`);
        
        db.run(`CREATE TABLE IF NOT EXISTS blocked_devices (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ip_address TEXT UNIQUE NOT NULL,
            reason TEXT,
            blocked_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`);
        
        db.run(`CREATE TABLE IF NOT EXISTS reports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            reported_ip TEXT NOT NULL,
            reporter_ip TEXT NOT NULL,
            reason TEXT NOT NULL,
            details TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`);
        
        db.run(`CREATE TABLE IF NOT EXISTS online_users (
            socket_id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            username TEXT NOT NULL,
            ip_address TEXT NOT NULL,
            joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users (id)
        )`);
        
        console.log('Database tables created/verified.');
    }
});

// Serve static files
app.use(express.static(__dirname));
app.use(express.json());

// Create HTTP server
const server = require('http').createServer(app);

// Create WebSocket server
const wss = new WebSocket.Server({ server });

// Store connected clients
const clients = new Map();
const waitingUsers = [];
const userPairs = new Map();

// Function to get client IP
function getClientIP(req) {
    return req.headers['x-forwarded-for'] || 
           req.connection.remoteAddress || 
           req.socket.remoteAddress || 
           req.connection.socket.remoteAddress;
}

// Check if IP is blocked
function isIPBlocked(ip, callback) {
    db.get('SELECT * FROM blocked_devices WHERE ip_address = ?', [ip], (err, row) => {
        callback(err, !!row);
    });
}

// Add user to database
function addUserToDB(userId, username, ip) {
    db.run(`INSERT OR REPLACE INTO users (id, username, ip_address, last_seen) 
            VALUES (?, ?, ?, CURRENT_TIMESTAMP)`, 
            [userId, username, ip]);
    
    console.log(`User added/updated in DB: ${username} (${ip})`);
}

// Add online user to database
function addOnlineUser(socketId, userId, username, ip) {
    db.run(`INSERT OR REPLACE INTO online_users (socket_id, user_id, username, ip_address) 
            VALUES (?, ?, ?, ?)`, 
            [socketId, userId, username, ip]);
}

// Remove online user from database
function removeOnlineUser(socketId) {
    db.run('DELETE FROM online_users WHERE socket_id = ?', [socketId]);
}

// Get online count
function getOnlineCount(callback) {
    db.get('SELECT COUNT(*) as count FROM online_users', (err, row) => {
        callback(err, row ? row.count : 0);
    });
}

// Get all online users
function getAllOnlineUsers(callback) {
    db.all('SELECT * FROM online_users', (err, rows) => {
        callback(err, rows || []);
    });
}

// Add report
function addReport(reportedIP, reporterIP, reason, details) {
    db.run(`INSERT INTO reports (reported_ip, reporter_ip, reason, details) 
            VALUES (?, ?, ?, ?)`, 
            [reportedIP, reporterIP, reason, details]);
    console.log(`Report added for IP: ${reportedIP}`);
}

// Block device
function blockDevice(ip, reason) {
    db.run(`INSERT OR REPLACE INTO blocked_devices (ip_address, reason) 
            VALUES (?, ?)`, 
            [ip, reason]);
    console.log(`Device blocked: ${ip}`);
    
    // Notify all clients with this IP
    clients.forEach((client, socketId) => {
        if (client.ip === ip && client.ws.readyState === WebSocket.OPEN) {
            client.ws.send(JSON.stringify({
                type: 'blocked',
                message: 'Your device has been blocked from using this service.'
            }));
            client.ws.close();
        }
    });
}

// Unblock device
function unblockDevice(ip) {
    db.run('DELETE FROM blocked_devices WHERE ip_address = ?', [ip]);
    console.log(`Device unblocked: ${ip}`);
}

// Get all reports
function getAllReports(callback) {
    db.all('SELECT * FROM reports ORDER BY created_at DESC', (err, rows) => {
        callback(err, rows || []);
    });
}

// Get all blocked devices
function getAllBlockedDevices(callback) {
    db.all('SELECT * FROM blocked_devices ORDER BY blocked_at DESC', (err, rows) => {
        callback(err, rows || []);
    });
}

// Dismiss report
function dismissReport(id) {
    db.run('DELETE FROM reports WHERE id = ?', [id]);
}

// Get total users count
function getTotalUsers(callback) {
    db.get('SELECT COUNT(*) as count FROM users', (err, row) => {
        callback(err, row ? row.count : 0);
    });
}

// Get database size
function getDBSize(callback) {
    fs.stat('./database.db', (err, stats) => {
        if (err) {
            callback(err, null);
        } else {
            const sizeMB = (stats.size / (1024 * 1024)).toFixed(2);
            callback(null, `${sizeMB} MB`);
        }
    });
}

// WebSocket connection handler
wss.on('connection', (ws, req) => {
    const clientId = uuidv4();
    const clientIP = getClientIP(req).replace('::ffff:', '');
    
    console.log(`New client connected: ${clientId} from ${clientIP}`);
    
    // Check if IP is blocked
    isIPBlocked(clientIP, (err, blocked) => {
        if (blocked) {
            ws.send(JSON.stringify({
                type: 'blocked',
                message: 'Your device has been blocked from using this service.'
            }));
            ws.close();
            return;
        }
        
        // Store client information
        const client = {
            id: clientId,
            ws: ws,
            ip: clientIP,
            username: null,
            partner: null,
            room: null
        };
        
        clients.set(clientId, client);
        
        // Send online count
        getOnlineCount((err, count) => {
            if (!err) {
                ws.send(JSON.stringify({
                    type: 'onlineCount',
                    count: count
                }));
            }
        });
        
        // Handle messages from client
        ws.on('message', (message) => {
            try {
                const data = JSON.parse(message);
                handleClientMessage(clientId, data);
            } catch (error) {
                console.error('Error parsing message:', error);
            }
        });
        
        // Handle client disconnect
        ws.on('close', () => {
            console.log(`Client disconnected: ${clientId}`);
            
            // Remove from waiting list
            const waitingIndex = waitingUsers.indexOf(clientId);
            if (waitingIndex > -1) {
                waitingUsers.splice(waitingIndex, 1);
            }
            
            // Notify partner if paired
            const client = clients.get(clientId);
            if (client && client.partner) {
                const partnerId = client.partner;
                const partner = clients.get(partnerId);
                
                if (partner) {
                    partner.partner = null;
                    partner.ws.send(JSON.stringify({
                        type: 'partnerDisconnected'
                    }));
                    
                    // Add partner back to waiting list
                    if (partner.username) {
                        waitingUsers.push(partnerId);
                    }
                }
                
                // Remove from pairs
                userPairs.delete(clientId);
                userPairs.delete(partnerId);
            }
            
            // Remove from database
            removeOnlineUser(clientId);
            
            // Remove from clients map
            clients.delete(clientId);
            
            // Update online count for all
            broadcastOnlineCount();
        });
        
        ws.on('error', (error) => {
            console.error(`WebSocket error for client ${clientId}:`, error);
        });
    });
});

// Handle client messages
function handleClientMessage(clientId, data) {
    const client = clients.get(clientId);
    if (!client) return;
    
    switch (data.type) {
        case 'join':
            client.username = data.username || 'Anonymous';
            
            // Add to database
            addUserToDB(clientId, client.username, client.ip);
            addOnlineUser(clientId, clientId, client.username, client.ip);
            
            console.log(`${client.username} joined from ${client.ip}`);
            break;
            
        case 'findPartner':
            if (!client.username) {
                client.ws.send(JSON.stringify({
                    type: 'error',
                    message: 'Please set a username first'
                }));
                return;
            }
            
            // Add to waiting list if not already
            if (!waitingUsers.includes(clientId) && !client.partner) {
                waitingUsers.push(clientId);
                console.log(`${client.username} is waiting for a partner`);
            }
            
            // Try to match
            matchUsers();
            break;
            
        case 'nextPerson':
            if (client.partner) {
                // Notify partner
                const partner = clients.get(client.partner);
                if (partner) {
                    partner.partner = null;
                    partner.ws.send(JSON.stringify({
                        type: 'partnerDisconnected'
                    }));
                    
                    // Add partner back to waiting list
                    if (partner.username) {
                        waitingUsers.push(client.partner);
                    }
                }
                
                // Remove from pairs
                userPairs.delete(clientId);
                userPairs.delete(client.partner);
                client.partner = null;
            }
            
            // Add back to waiting list
            if (client.username && !waitingUsers.includes(clientId)) {
                waitingUsers.push(clientId);
            }
            
            // Try to match
            matchUsers();
            break;
            
        case 'leave':
            // Client is leaving voluntarily
            if (client.partner) {
                const partner = clients.get(client.partner);
                if (partner) {
                    partner.ws.send(JSON.stringify({
                        type: 'partnerDisconnected'
                    }));
                    partner.partner = null;
                    
                    // Add partner back to waiting list
                    if (partner.username) {
                        waitingUsers.push(client.partner);
                    }
                }
                
                userPairs.delete(clientId);
                userPairs.delete(client.partner);
            }
            
            // Remove from waiting list
            const waitingIndex = waitingUsers.indexOf(clientId);
            if (waitingIndex > -1) {
                waitingUsers.splice(waitingIndex, 1);
            }
            
            client.partner = null;
            break;
            
        case 'offer':
        case 'answer':
        case 'iceCandidate':
            // Forward WebRTC signaling messages to partner
            if (client.partner) {
                const partner = clients.get(client.partner);
                if (partner && partner.ws.readyState === WebSocket.OPEN) {
                    const forwardData = { ...data };
                    forwardData.from = clientId;
                    partner.ws.send(JSON.stringify(forwardData));
                }
            }
            break;
            
        case 'message':
            // Forward chat message to partner
            if (client.partner) {
                const partner = clients.get(client.partner);
                if (partner && partner.ws.readyState === WebSocket.OPEN) {
                    partner.ws.send(JSON.stringify({
                        type: 'message',
                        message: data.message,
                        from: client.username
                    }));
                }
            }
            break;
            
        case 'report':
            // Handle user report
            const reportedClient = clients.get(data.reportedUserId);
            if (reportedClient) {
                addReport(reportedClient.ip, client.ip, data.reason, data.details);
                client.ws.send(JSON.stringify({
                    type: 'message',
                    message: 'Thank you for reporting. Our team will review this user.',
                    from: 'System'
                }));
            }
            break;
            
        case 'getOnlineCount':
            getOnlineCount((err, count) => {
                if (!err) {
                    client.ws.send(JSON.stringify({
                        type: 'onlineCount',
                        count: count
                    }));
                }
            });
            break;
    }
}

// Match users from waiting list
function matchUsers() {
    while (waitingUsers.length >= 2) {
        const user1Id = waitingUsers.shift();
        const user2Id = waitingUsers.shift();
        
        const user1 = clients.get(user1Id);
        const user2 = clients.get(user2Id);
        
        if (user1 && user2 && user1.ws.readyState === WebSocket.OPEN && user2.ws.readyState === WebSocket.OPEN) {
            // Pair them
            user1.partner = user2Id;
            user2.partner = user1Id;
            
            // Store pair
            userPairs.set(user1Id, user2Id);
            userPairs.set(user2Id, user1Id);
            
            // Notify both users
            user1.ws.send(JSON.stringify({
                type: 'matched',
                partner: {
                    id: user2Id,
                    username: user2.username
                }
            }));
            
            user2.ws.send(JSON.stringify({
                type: 'matched',
                partner: {
                    id: user1Id,
                    username: user1.username
                }
            }));
            
            console.log(`Matched ${user1.username} with ${user2.username}`);
        } else {
            // If one user is no longer available, put the other back in waiting
            if (user1 && user1.ws.readyState === WebSocket.OPEN) {
                waitingUsers.push(user1Id);
            }
            if (user2 && user2.ws.readyState === WebSocket.OPEN) {
                waitingUsers.push(user2Id);
            }
        }
    }
}

// Broadcast online count to all clients
function broadcastOnlineCount() {
    getOnlineCount((err, count) => {
        if (!err) {
            const countMessage = JSON.stringify({
                type: 'onlineCount',
                count: count
            });
            
            clients.forEach((client) => {
                if (client.ws.readyState === WebSocket.OPEN) {
                    client.ws.send(countMessage);
                }
            });
        }
    });
}

// Admin API endpoints
app.post('/admin/block', (req, res) => {
    const { ip, reason } = req.body;
    
    if (!ip) {
        return res.json({ success: false, message: 'IP address required' });
    }
    
    blockDevice(ip, reason || 'Blocked by admin');
    res.json({ success: true, message: `IP ${ip} blocked successfully` });
});

app.post('/admin/unblock', (req, res) => {
    const { ip } = req.body;
    
    if (!ip) {
        return res.json({ success: false, message: 'IP address required' });
    }
    
    unblockDevice(ip);
    res.json({ success: true, message: `IP ${ip} unblocked` });
});

app.post('/admin/dismiss-report', (req, res) => {
    const { id } = req.body;
    
    if (!id) {
        return res.json({ success: false, message: 'Report ID required' });
    }
    
    dismissReport(id);
    res.json({ success: true, message: 'Report dismissed' });
});

app.get('/admin/data', (req, res) => {
    // Get all data for admin panel
    Promise.all([
        new Promise(resolve => getTotalUsers((err, count) => resolve(count))),
        new Promise(resolve => getOnlineCount((err, count) => resolve(count))),
        new Promise(resolve => getAllReports((err, reports) => resolve(reports || []))),
        new Promise(resolve => getAllBlockedDevices((err, blocked) => resolve(blocked || []))),
        new Promise(resolve => getAllOnlineUsers((err, online) => resolve(online || []))),
        new Promise(resolve => getDBSize((err, size) => resolve(size)))
    ])
    .then(([totalUsers, onlineUsers, reports, blocked, online, dbSize]) => {
        res.json({
            success: true,
            totalUsers,
            onlineUsers,
            totalReports: reports.length,
            blockedUsers: blocked.length,
            reports,
            blocked,
            online,
            dbSize
        });
    })
    .catch(error => {
        res.json({ success: false, message: 'Error fetching admin data' });
    });
});

// Serve main HTML files
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/admin.html', (req, res) => {
    res.sendFile(path.join(__dirname, 'admin.html'));
});

// Start server
server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    console.log(`Main page: http://localhost:${PORT}`);
    console.log(`Admin panel: http://localhost:${PORT}/admin.html`);
    console.log('Developer: Nitish Sharma');
    console.log('Powered by BLACK 🖤 ENTHEM');
});

// Clean up online users periodically
setInterval(() => {
    // Remove users who have been offline for more than 5 minutes
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    db.run('DELETE FROM online_users WHERE joined_at < ?', [fiveMinutesAgo]);
}, 5 * 60 * 1000);

// Update online count every 10 seconds
setInterval(() => {
    broadcastOnlineCount();
}, 10000);