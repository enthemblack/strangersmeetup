// Client-side JavaScript for Anonymous Video Chat
class VideoChat {
    constructor() {
        this.socket = null;
        this.peerConnection = null;
        this.localStream = null;
        this.remoteStream = null;
        this.username = '';
        this.currentPartner = null;
        this.dataChannel = null;
        this.configuration = {
            iceServers: [
                { urls: 'stun:stun.l.google.com:19302' },
                { urls: 'stun:stun1.l.google.com:19302' }
            ]
        };
        
        this.initialize();
    }
    
    initialize() {
        // DOM Elements
        this.joinScreen = document.getElementById('joinScreen');
        this.chatScreen = document.getElementById('chatScreen');
        this.usernameInput = document.getElementById('username');
        this.joinBtn = document.getElementById('joinBtn');
        this.nextBtn = document.getElementById('nextBtn');
        this.reportBtn = document.getElementById('reportBtn');
        this.endCallBtn = document.getElementById('endCall');
        this.toggleVideoBtn = document.getElementById('toggleVideo');
        this.toggleAudioBtn = document.getElementById('toggleAudio');
        this.messageInput = document.getElementById('messageInput');
        this.sendBtn = document.getElementById('sendBtn');
        this.messagesContainer = document.getElementById('messages');
        this.localVideo = document.getElementById('localVideo');
        this.remoteVideo = document.getElementById('remoteVideo');
        this.partnerName = document.getElementById('partnerName');
        this.remoteLabel = document.getElementById('remoteLabel');
        this.onlineCount = document.getElementById('onlineCount');
        
        // Modal Elements
        this.reportModal = document.getElementById('reportModal');
        this.cancelReport = document.getElementById('cancelReport');
        this.submitReport = document.getElementById('submitReport');
        
        // Event Listeners
        this.joinBtn.addEventListener('click', () => this.joinChat());
        this.nextBtn.addEventListener('click', () => this.nextPerson());
        this.reportBtn.addEventListener('click', () => this.showReportModal());
        this.endCallBtn.addEventListener('click', () => this.endCall());
        this.toggleVideoBtn.addEventListener('click', () => this.toggleVideo());
        this.toggleAudioBtn.addEventListener('click', () => this.toggleAudio());
        this.sendBtn.addEventListener('click', () => this.sendMessage());
        this.messageInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') this.sendMessage();
        });
        
        // Modal events
        this.cancelReport.addEventListener('click', () => this.hideReportModal());
        this.submitReport.addEventListener('click', () => this.submitReport());
        
        // Initialize WebSocket
        this.connectWebSocket();
        
        // Auto-focus username input
        this.usernameInput.focus();
    }
    
    async connectWebSocket() {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${window.location.host}`;
        
        this.socket = new WebSocket(wsUrl);
        
        this.socket.onopen = () => {
            console.log('Connected to signaling server');
            this.updateOnlineCount();
        };
        
        this.socket.onmessage = async (event) => {
            const data = JSON.parse(event.data);
            console.log('Received:', data.type);
            
            switch (data.type) {
                case 'onlineCount':
                    this.onlineCount.textContent = data.count;
                    break;
                    
                case 'matched':
                    this.currentPartner = data.partner;
                    this.partnerName.textContent = data.partner.username;
                    this.remoteLabel.textContent = data.partner.username;
                    await this.startCall();
                    break;
                    
                case 'offer':
                    await this.handleOffer(data.offer, data.from);
                    break;
                    
                case 'answer':
                    await this.handleAnswer(data.answer);
                    break;
                    
                case 'iceCandidate':
                    await this.handleIceCandidate(data.candidate);
                    break;
                    
                case 'message':
                    this.receiveMessage(data.message, data.from);
                    break;
                    
                case 'partnerDisconnected':
                    this.showNotification('Partner disconnected. Finding next person...');
                    this.findNextPartner();
                    break;
                    
                case 'error':
                    this.showNotification(data.message, 'error');
                    break;
                    
                case 'blocked':
                    this.showNotification('Your device has been blocked from using this service.', 'error');
                    this.socket.close();
                    break;
            }
        };
        
        this.socket.onclose = () => {
            console.log('Disconnected from signaling server');
            setTimeout(() => this.connectWebSocket(), 3000);
        };
        
        this.socket.onerror = (error) => {
            console.error('WebSocket error:', error);
        };
    }
    
    updateOnlineCount() {
        if (this.socket && this.socket.readyState === WebSocket.OPEN) {
            this.socket.send(JSON.stringify({ type: 'getOnlineCount' }));
        }
    }
    
    async joinChat() {
        this.username = this.usernameInput.value.trim();
        
        if (!this.username) {
            this.showNotification('Please enter a display name', 'warning');
            this.usernameInput.focus();
            return;
        }
        
        if (this.username.length > 20) {
            this.showNotification('Name too long (max 20 characters)', 'warning');
            return;
        }
        
        // Send join request
        this.socket.send(JSON.stringify({
            type: 'join',
            username: this.username
        }));
        
        // Get user media
        try {
            this.localStream = await navigator.mediaDevices.getUserMedia({
                video: true,
                audio: true
            });
            
            this.localVideo.srcObject = this.localStream;
            
            // Switch to chat screen
            this.joinScreen.classList.remove('active');
            this.chatScreen.classList.add('active');
            
            this.showNotification('Looking for someone to chat with...', 'info');
            
            // Start finding partner
            this.findPartner();
            
        } catch (error) {
            console.error('Error accessing media devices:', error);
            this.showNotification('Cannot access camera/microphone. Please check permissions.', 'error');
            
            // Still join without media
            this.joinScreen.classList.remove('active');
            this.chatScreen.classList.add('active');
            this.findPartner();
        }
    }
    
    findPartner() {
        this.socket.send(JSON.stringify({
            type: 'findPartner'
        }));
    }
    
    findNextPartner() {
        this.cleanupCurrentCall();
        this.findPartner();
    }
    
    nextPerson() {
        this.showNotification('Finding next person...', 'info');
        this.socket.send(JSON.stringify({
            type: 'nextPerson'
        }));
        this.findNextPartner();
    }
    
    async startCall() {
        try {
            // Create peer connection
            this.peerConnection = new RTCPeerConnection(this.configuration);
            
            // Add local stream to connection
            if (this.localStream) {
                this.localStream.getTracks().forEach(track => {
                    this.peerConnection.addTrack(track, this.localStream);
                });
            }
            
            // Handle remote stream
            this.peerConnection.ontrack = (event) => {
                if (!this.remoteStream) {
                    this.remoteStream = new MediaStream();
                    this.remoteVideo.srcObject = this.remoteStream;
                }
                event.streams[0].getTracks().forEach(track => {
                    this.remoteStream.addTrack(track);
                });
            };
            
            // Handle ICE candidates
            this.peerConnection.onicecandidate = (event) => {
                if (event.candidate && this.socket) {
                    this.socket.send(JSON.stringify({
                        type: 'iceCandidate',
                        candidate: event.candidate,
                        to: this.currentPartner.id
                    }));
                }
            };
            
            // Handle connection state
            this.peerConnection.onconnectionstatechange = () => {
                console.log('Connection state:', this.peerConnection.connectionState);
                if (this.peerConnection.connectionState === 'disconnected' ||
                    this.peerConnection.connectionState === 'failed') {
                    this.findNextPartner();
                }
            };
            
            // Create data channel for text chat
            this.dataChannel = this.peerConnection.createDataChannel('chat');
            this.setupDataChannel();
            
            // Create and send offer
            const offer = await this.peerConnection.createOffer();
            await this.peerConnection.setLocalDescription(offer);
            
            this.socket.send(JSON.stringify({
                type: 'offer',
                offer: offer,
                to: this.currentPartner.id
            }));
            
        } catch (error) {
            console.error('Error starting call:', error);
            this.showNotification('Error starting call', 'error');
            this.findNextPartner();
        }
    }
    
    async handleOffer(offer, from) {
        try {
            this.peerConnection = new RTCPeerConnection(this.configuration);
            
            // Add local stream
            if (this.localStream) {
                this.localStream.getTracks().forEach(track => {
                    this.peerConnection.addTrack(track, this.localStream);
                });
            }
            
            // Handle remote stream
            this.peerConnection.ontrack = (event) => {
                if (!this.remoteStream) {
                    this.remoteStream = new MediaStream();
                    this.remoteVideo.srcObject = this.remoteStream;
                }
                event.streams[0].getTracks().forEach(track => {
                    this.remoteStream.addTrack(track);
                });
            };
            
            // Handle ICE candidates
            this.peerConnection.onicecandidate = (event) => {
                if (event.candidate && this.socket) {
                    this.socket.send(JSON.stringify({
                        type: 'iceCandidate',
                        candidate: event.candidate,
                        to: from
                    }));
                }
            };
            
            // Handle data channel
            this.peerConnection.ondatachannel = (event) => {
                this.dataChannel = event.channel;
                this.setupDataChannel();
            };
            
            // Set remote description
            await this.peerConnection.setRemoteDescription(new RTCSessionDescription(offer));
            
            // Create and send answer
            const answer = await this.peerConnection.createAnswer();
            await this.peerConnection.setLocalDescription(answer);
            
            this.socket.send(JSON.stringify({
                type: 'answer',
                answer: answer,
                to: from
            }));
            
        } catch (error) {
            console.error('Error handling offer:', error);
            this.showNotification('Error connecting to partner', 'error');
            this.findNextPartner();
        }
    }
    
    async handleAnswer(answer) {
        try {
            await this.peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
        } catch (error) {
            console.error('Error handling answer:', error);
        }
    }
    
    async handleIceCandidate(candidate) {
        try {
            if (this.peerConnection && candidate) {
                await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
            }
        } catch (error) {
            console.error('Error handling ICE candidate:', error);
        }
    }
    
    setupDataChannel() {
        this.dataChannel.onopen = () => {
            console.log('Data channel opened');
        };
        
        this.dataChannel.onmessage = (event) => {
            this.receiveMessage(event.data, 'remote');
        };
        
        this.dataChannel.onclose = () => {
            console.log('Data channel closed');
        };
    }
    
    sendMessage() {
        const message = this.messageInput.value.trim();
        if (!message) return;
        
        if (this.dataChannel && this.dataChannel.readyState === 'open') {
            // Encrypt message (simple XOR encryption for demonstration)
            const encrypted = this.encryptMessage(message);
            this.dataChannel.send(encrypted);
            
            // Display message locally
            this.displayMessage(message, 'self');
            this.messageInput.value = '';
        } else {
            this.showNotification('Chat not ready yet', 'warning');
        }
    }
    
    receiveMessage(encryptedMessage, from) {
        // Decrypt message
        const message = this.decryptMessage(encryptedMessage);
        
        if (from === 'remote') {
            this.displayMessage(message, 'remote');
        } else {
            // Message from server
            this.displayMessage(`System: ${message}`, 'system');
        }
    }
    
    displayMessage(message, sender) {
        const messageElement = document.createElement('div');
        messageElement.className = `message ${sender}`;
        messageElement.textContent = message;
        
        this.messagesContainer.appendChild(messageElement);
        this.messagesContainer.scrollTop = this.messagesContainer.scrollHeight;
    }
    
    encryptMessage(message) {
        // Simple XOR encryption (replace with proper E2E encryption in production)
        const key = 42; // Simple key for demo
        let encrypted = '';
        for (let i = 0; i < message.length; i++) {
            encrypted += String.fromCharCode(message.charCodeAt(i) ^ key);
        }
        return btoa(encrypted); // Base64 encode
    }
    
    decryptMessage(encrypted) {
        try {
            const decoded = atob(encrypted);
            const key = 42;
            let decrypted = '';
            for (let i = 0; i < decoded.length; i++) {
                decrypted += String.fromCharCode(decoded.charCodeAt(i) ^ key);
            }
            return decrypted;
        } catch (error) {
            return encrypted; // Return as-is if decryption fails
        }
    }
    
    endCall() {
        this.cleanupCurrentCall();
        this.findNextPartner();
        this.showNotification('Call ended. Finding next person...', 'info');
    }
    
    cleanupCurrentCall() {
        // Close peer connection
        if (this.peerConnection) {
            this.peerConnection.close();
            this.peerConnection = null;
        }
        
        // Clear remote video
        if (this.remoteVideo.srcObject) {
            this.remoteVideo.srcObject.getTracks().forEach(track => track.stop());
            this.remoteVideo.srcObject = null;
        }
        
        this.remoteStream = null;
        this.dataChannel = null;
        this.currentPartner = null;
        
        // Clear messages
        this.messagesContainer.innerHTML = '';
        this.partnerName.textContent = 'Stranger';
        this.remoteLabel.textContent = 'Stranger';
    }
    
    async toggleVideo() {
        if (this.localStream) {
            const videoTrack = this.localStream.getVideoTracks()[0];
            if (videoTrack) {
                videoTrack.enabled = !videoTrack.enabled;
                this.toggleVideoBtn.classList.toggle('active', videoTrack.enabled);
                this.showNotification(
                    videoTrack.enabled ? 'Video enabled' : 'Video disabled',
                    'info'
                );
            }
        }
    }
    
    async toggleAudio() {
        if (this.localStream) {
            const audioTrack = this.localStream.getAudioTracks()[0];
            if (audioTrack) {
                audioTrack.enabled = !audioTrack.enabled;
                this.toggleAudioBtn.classList.toggle('active', audioTrack.enabled);
                this.showNotification(
                    audioTrack.enabled ? 'Microphone enabled' : 'Microphone disabled',
                    'info'
                );
            }
        }
    }
    
    showReportModal() {
        this.reportModal.style.display = 'flex';
        setTimeout(() => this.reportModal.classList.add('active'), 10);
    }
    
    hideReportModal() {
        this.reportModal.classList.remove('active');
        setTimeout(() => this.reportModal.style.display = 'none', 300);
    }
    
    submitReport() {
        const reason = document.getElementById('reportReason').value;
        const details = document.getElementById('reportDetails').value;
        
        if (this.currentPartner) {
            this.socket.send(JSON.stringify({
                type: 'report',
                reportedUserId: this.currentPartner.id,
                reason: reason,
                details: details
            }));
            
            this.showNotification('User reported. Thank you for keeping the community safe.', 'success');
            this.hideReportModal();
            this.nextPerson();
        }
    }
    
    showNotification(message, type = 'info') {
        const notification = document.getElementById('notification');
        notification.textContent = message;
        notification.className = `notification ${type}`;
        notification.style.display = 'block';
        
        setTimeout(() => {
            notification.style.display = 'none';
        }, 3000);
    }
}

// Initialize the video chat when page loads
document.addEventListener('DOMContentLoaded', () => {
    window.videoChat = new VideoChat();
    
    // Add admin panel link handler
    const adminLink = document.querySelector('.admin-link');
    if (adminLink) {
        adminLink.addEventListener('click', (e) => {
            if (!confirm('You will be redirected to admin panel. Continue?')) {
                e.preventDefault();
            }
        });
    }
    
    // Handle beforeunload
    window.addEventListener('beforeunload', () => {
        if (window.videoChat.socket) {
            window.videoChat.socket.send(JSON.stringify({ type: 'leave' }));
        }
    });
});