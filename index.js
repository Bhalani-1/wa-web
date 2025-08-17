const { 
    makeWASocket, 
    DisconnectReason, 
    makeCacheableSignalKeyStore, 
    fetchLatestBaileysVersion, 
    downloadMediaMessage,
    useMultiFileAuthState 
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const readline = require('readline');
const path = require('path');
class WhatsAppClient {
    constructor() {
        this.client = null;
        this.rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout
        });
    }
        async question(text) {
            return new Promise((resolve) => {
                this.rl.question(text, resolve);
            });
        }
        async initialize() {
            const { state, saveCreds } = await useMultiFileAuthState('auth_info');
            const { version } = await fetchLatestBaileysVersion();

            this.client = makeWASocket({
                version,
                logger: pino({ level: 'silent' }),
                printQRInTerminal: false,
                auth: {
                    creds: state.creds,
                    keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "fatal" }))
                }
            });
            if (!this.client.authState.creds.registered) {
                const phoneNumber = await this.question('Please enter your phone number (with country code, no + or spaces): ');
                try {
                    const code = await this.client.requestPairingCode(phoneNumber);
                    console.log(`Your pairing code: ${code}`);
                    console.log('Please enter this code in your WhatsApp app');
                } catch (error) {
                    console.error('Error requesting pairing code:', error);
                    process.exit(1);
                }
            }
            this.client.ev.on('creds.update', saveCreds);
            this.client.ev.on('connection.update', this.handleConnection.bind(this));
            this.client.ev.on('messages.upsert', this.handleMessages.bind(this));
        }
        handleConnection(update) {
            const { connection, lastDisconnect } = update;
            
            if (connection === 'close') {
                const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
                console.log('Connection closed due to ', lastDisconnect?.error, ', reconnecting ', shouldReconnect);
                if (shouldReconnect) {
                    this.initialize();
                }
            } else if (connection === 'open') {
                console.log('Connected successfully!');
                this.startCommandInterface();
            }
        }
        async handleMessages({ messages }) {
            for (const message of messages) {
                if (!message.message) continue;
                const messageType = Object.keys(message.message)[0];
                const sender = message.key.remoteJid;
                console.log('\n=== New Message ===');
                console.log('From:', sender);
                console.log('Type:', messageType);
                switch (messageType) {
                    case 'conversation':
                    case 'extendedTextMessage':
                        const text = message.message[messageType].text || message.message[messageType];
                        console.log('Text:', text);
                        break;
                    case 'imageMessage':
                        console.log('Image Caption:', message.message.imageMessage.caption);
                        await this.saveMedia(message.message.imageMessage, 'image');
                        break;
                    case 'videoMessage':
                        console.log('Video Caption:', message.message.videoMessage.caption);
                        await this.saveMedia(message.message.videoMessage, 'video');
                        break;
                    case 'documentMessage':
                        console.log('Document Name:', message.message.documentMessage.fileName);
                        await this.saveMedia(message.message.documentMessage, 'document');
                        break;
                    case 'audioMessage':
                        console.log('Audio received');
                        await this.saveMedia(message.message.audioMessage, 'audio');
                        break;
                    case 'locationMessage':
                        console.log('Location:', {
                            latitude: message.message.locationMessage.degreesLatitude,
                            longitude: message.message.locationMessage.degreesLongitude
                        });
                        break;
                    case 'stickerMessage':
                        console.log('Sticker received');
                        await this.saveMedia(message.message.stickerMessage, 'sticker');
                        break;
                }
            }
        }
        async saveMedia(mediaMessage, type) {
            try {
                const buffer = await downloadMediaMessage(
                    { message: { [type + 'Message']: mediaMessage } },
                    'buffer',
                    {},
                    { 
                        logger: pino({ level: 'silent' })
                    }
                );
                const fileName = mediaMessage.fileName || `${type}_${Date.now()}.${this.getExtension(type)}`;
                const filePath = path.join(__dirname, 'media', fileName);
                if (!fs.existsSync(path.join(__dirname, 'media'))) {
                    fs.mkdirSync(path.join(__dirname, 'media'));
                }
                fs.writeFileSync(filePath, buffer);
                console.log(`Saved ${type} to:`, filePath);
            } catch (error) {
                console.error(`Error saving ${type}:`, error);
            }
        }
        getExtension(type) {
            switch (type) {
                case 'image': return 'jpg';
                case 'video': return 'mp4';
                case 'audio': return 'mp3';
                case 'sticker': return 'webp';
                default: return 'bin';
            }
        }
        async startCommandInterface() {
            console.log('\nWhatsApp Client Commands:');
            console.log('1. Send message: send <number> <message>');
            console.log('2. Send image: image <number> <path> [caption]');
            console.log('3. Send video: video <number> <path> [caption]');
            console.log('4. Send document: doc <number> <path> [caption]');
            console.log('5. Send location: location <number> <latitude> <longitude>');
            console.log('6. Exit: exit\n');
            while (true) {
                const command = await this.question('Enter command: ');
                const args = command.split(' ');
                try {
                    switch (args[0].toLowerCase()) {
                        case 'send':
                            if (args.length < 3) {
                                console.log('Usage: send <number> <message>');
                                continue;
                            }
                            await this.sendMessage(args[1], args.slice(2).join(' '));
                            break;

                        case 'image':
                            if (args.length < 3) {
                                console.log('Usage: image <number> <path> [caption]');
                                continue;
                            }
                            await this.sendImage(args[1], args[2], args.slice(3).join(' '));
                            break;

                        case 'video':
                            if (args.length < 3) {
                                console.log('Usage: video <number> <path> [caption]');
                                continue;
                            }
                            await this.sendVideo(args[1], args[2], args.slice(3).join(' '));
                            break;

                        case 'doc':
                            if (args.length < 3) {
                                console.log('Usage: doc <number> <path> [caption]');
                                continue;
                            }
                            await this.sendDocument(args[1], args[2], args.slice(3).join(' '));
                            break;

                        case 'location':
                            if (args.length < 4) {
                                console.log('Usage: location <number> <latitude> <longitude>');
                                continue;
                            }
                            await this.sendLocation(args[1], parseFloat(args[2]), parseFloat(args[3]));
                            break;
                        case 'exit':
                            console.log('Exiting...');
                            process.exit(0);
                            break;
                        default:
                            console.log('Unknown command');
                    }
                } catch (error) {
                    console.error('Error executing command:', error);
                }
            }
        }
        formatNumber(number) {
            const cleaned = number.replace(/\D/g, '');
            return cleaned.endsWith('@s.whatsapp.net') ? cleaned : `${cleaned}@s.whatsapp.net`;
        }
        async sendMessage(to, text) {
            try {
                const jid = this.formatNumber(to);
                await this.client.sendMessage(jid, { text });
                console.log('Message sent successfully');
            } catch (error) {
                console.error('Error sending message:', error);
            }
        }
        async sendImage(to, imagePath, caption = '') {
            try {
                const jid = this.formatNumber(to);
                await this.client.sendMessage(jid, {
                    image: { url: imagePath },
                    caption
                });
                console.log('Image sent successfully');
            } catch (error) {
                console.error('Error sending image:', error);
            }
        }
        async sendVideo(to, videoPath, caption = '') {
            try {
                const jid = this.formatNumber(to);
                await this.client.sendMessage(jid, {
                    video: { url: videoPath },
                    caption
                });
                console.log('Video sent successfully');
            } catch (error) {
                console.error('Error sending video:', error);
            }
        }
        async sendDocument(to, docPath, caption = '') {
            try {
                const jid = this.formatNumber(to);
                await this.client.sendMessage(jid, {
                    document: { url: docPath },
                    caption,
                    fileName: path.basename(docPath)
                });
                console.log('Document sent successfully');
            } catch (error) {
                console.error('Error sending document:', error);
            }
        }
        async sendLocation(to, latitude, longitude) {
            try {
                const jid = this.formatNumber(to);
                await this.client.sendMessage(jid, { 
                    location: { 
                        degreesLatitude: latitude, 
                        degreesLongitude: longitude 
                    }
                });
                console.log('Location sent successfully');
            } catch (error) {
                console.error('Error sending location:', error);
            }
        }
}
const client = new WhatsAppClient();
client.initialize().catch(console.error);
