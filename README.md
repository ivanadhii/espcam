# ESP32-CAM Viewer

Modern web-based viewer for ESP32-CAM with multi-client streaming support, real-time bitrate monitoring, and auto brightness control.

## Features

- **Multi-Client Streaming**: Multiple devices can view the stream simultaneously
- **Real-time Bitrate Monitor**: Live bandwidth usage display
- **Auto Brightness Control**: Automatic brightness adjustment based on time of day
  - Day Mode (06:00 - 17:30): 100% brightness
  - Night Mode (17:30 - 06:00): 200% brightness
- **Manual Controls**:
  - Brightness slider (50-200%)
  - Flip horizontal/vertical
  - LED on/off control
- **Responsive Design**: Works perfectly on mobile and desktop
- **Modern UI**: Clean, dark-themed interface with smooth animations

## Architecture

### Multi-Client Broadcasting
The server acts as a broadcaster, maintaining a single connection to the ESP32-CAM and broadcasting frames to all connected clients:

```
ESP32-CAM → Server (1 connection) → Multiple Clients (broadcast)
```

This allows unlimited viewers without overloading the ESP32-CAM.

## Installation

### Using Docker (Recommended)

1. Clone the repository
2. Configure your ESP32-CAM IP in `docker-compose.yml`
3. Run:
```bash
make rebuild  # Build and start
make logs     # View logs
```

### Manual Installation

1. Install dependencies:
```bash
npm install
```

2. Set environment variables (optional):
```bash
export ESPCAM_HOST=192.168.0.50  # Your ESP32-CAM IP
export ESPCAM_PORT=80
export PORT=3000
```

3. Start server:
```bash
node server.js
```

## Configuration

### Environment Variables

- `ESPCAM_HOST`: ESP32-CAM IP address (default: `192.168.0.50`)
- `ESPCAM_PORT`: ESP32-CAM port (default: `80`)
- `PORT`: Server port (default: `3000`)

### Brightness Schedule

Edit the time ranges in `public/index.html`:

```javascript
const dayStart = 6 * 60;        // 06:00 (360 minutes)
const dayEnd = 17 * 60 + 30;    // 17:30 (1050 minutes)
```

## API Endpoints

### Stream
- `GET /stream` - MJPEG stream (multi-client)

### Controls
- `POST /api/led/on` - Turn LED on
- `POST /api/led/off` - Turn LED off
- `POST /api/forceframe` - Force frame capture

### Monitoring
- `GET /api/bitrate` - Get current bitrate, client count, and connection status
  ```json
  {
    "bitrate": 450000,
    "clients": 2,
    "connected": true
  }
  ```
- `GET /api/health` - Server health check

## Usage

1. Access the viewer at `http://localhost:3000`
2. The stream will auto-connect when you open the page
3. Toggle between Auto/Manual brightness mode
4. Use flip controls if camera is mounted upside down
5. Control LED for night vision

## Technical Details

### Server-Side Broadcasting
- Parses MJPEG frames using boundary detection
- Extracts JPEG frames (SOI `0xFF 0xD8` to EOI `0xFF 0xD9`)
- Broadcasts to all connected clients in real-time
- Auto-disconnects from ESP32-CAM when no clients connected

### Client-Side Features
- CSS filters for brightness enhancement
- Local transform for flip operations (no latency)
- Fetch API for bitrate monitoring
- Auto-updating time-based brightness

## License

MIT

## Credits

Built with Claude Code
