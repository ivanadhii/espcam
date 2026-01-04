// server.js
const http = require("http");
const express = require("express");

const app = express();

// ================= CONFIG =================
const ESP_HOST = process.env.ESPCAM_HOST || "192.168.0.50";
const ESP_PORT = parseInt(process.env.ESPCAM_PORT || "80", 10);
const PORT = parseInt(process.env.PORT || "3000", 10);

// ================= MULTI-CLIENT STREAM BROADCASTER =================
let espConnection = null;
let espResponse = null;
let clients = [];
let currentFrame = null;
let isConnecting = false;
let totalBytesReceived = 0;
let lastBitrateUpdate = Date.now();
let currentBitrate = 0;

function connectToESP32() {
  if (espConnection || isConnecting) return;

  isConnecting = true;
  console.log("Connecting to ESP32 stream...");

  espConnection = http.get(
    {
      host: ESP_HOST,
      port: ESP_PORT,
      path: "/stream",
      headers: {
        "User-Agent": "ESP32CAM-Proxy-Broadcaster",
        "Connection": "keep-alive",
      },
    },
    (espRes) => {
      espResponse = espRes;
      isConnecting = false;
      console.log("Connected to ESP32 stream");

      let buffer = Buffer.alloc(0);
      const boundary = "frame";

      espRes.on("data", (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        totalBytesReceived += chunk.length;

        // Calculate bitrate
        const now = Date.now();
        if (now - lastBitrateUpdate >= 1000) {
          const elapsed = (now - lastBitrateUpdate) / 1000;
          currentBitrate = (totalBytesReceived * 8) / elapsed;
          totalBytesReceived = 0;
          lastBitrateUpdate = now;
        }

        // Parse MJPEG frames
        while (buffer.length > 0) {
          const boundaryIndex = buffer.indexOf(`--${boundary}`);
          if (boundaryIndex === -1) break;

          const nextBoundary = buffer.indexOf(`--${boundary}`, boundaryIndex + boundary.length);
          if (nextBoundary === -1) break;

          const frame = buffer.slice(boundaryIndex, nextBoundary);
          buffer = buffer.slice(nextBoundary);

          // Extract JPEG data
          const jpegStart = frame.indexOf(Buffer.from([0xFF, 0xD8])); // JPEG SOI marker
          const jpegEnd = frame.indexOf(Buffer.from([0xFF, 0xD9])); // JPEG EOI marker

          if (jpegStart !== -1 && jpegEnd !== -1) {
            currentFrame = frame.slice(jpegStart, jpegEnd + 2);
            broadcastFrame(frame);
          }
        }
      });

      espRes.on("end", () => {
        console.log("ESP32 stream ended");
        cleanup();
      });

      espRes.on("error", (err) => {
        console.error("ESP32 stream error:", err.message);
        cleanup();
      });
    }
  );

  espConnection.on("error", (err) => {
    console.error("ESP32 connection error:", err.message);
    cleanup();
  });
}

function cleanup() {
  espConnection = null;
  espResponse = null;
  isConnecting = false;
  currentFrame = null;

  // Notify all clients
  clients.forEach(client => {
    try {
      client.end();
    } catch (e) {}
  });
  clients = [];
}

function broadcastFrame(frameData) {
  clients.forEach((client, index) => {
    try {
      if (!client.destroyed && client.writable) {
        client.write(frameData);
      } else {
        clients.splice(index, 1);
      }
    } catch (err) {
      clients.splice(index, 1);
    }
  });

  // Auto-disconnect if no clients
  if (clients.length === 0 && espConnection) {
    console.log("No clients, closing ESP32 connection");
    try {
      espConnection.destroy();
    } catch (e) {}
    cleanup();
  }
}

// ================= STATIC FRONTEND =================
app.use(express.static("public"));

// ================= CORS (OPTIONAL) =================
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  next();
});

// ================= MJPEG STREAM (MULTI-CLIENT) =================
app.get("/stream", (req, res) => {
  console.log(`Client connected to /stream (total: ${clients.length + 1})`);

  // Send headers
  res.writeHead(200, {
    "Content-Type": "multipart/x-mixed-replace; boundary=frame",
    "Cache-Control": "no-cache, no-store, must-revalidate",
    "Pragma": "no-cache",
    "Connection": "keep-alive",
  });

  // Add client to list
  clients.push(res);

  // Connect to ESP32 if not connected
  if (!espConnection && !isConnecting) {
    connectToESP32();
  }

  // Send current frame if available
  if (currentFrame) {
    try {
      res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${currentFrame.length}\r\n\r\n`);
      res.write(currentFrame);
      res.write('\r\n');
    } catch (e) {}
  }

  // Client disconnect
  req.on("close", () => {
    const index = clients.indexOf(res);
    if (index > -1) {
      clients.splice(index, 1);
    }
    console.log(`Client disconnected from /stream (remaining: ${clients.length})`);
  });
});

// ================= BITRATE API =================
app.get("/api/bitrate", (req, res) => {
  res.json({
    bitrate: currentBitrate,
    clients: clients.length,
    connected: !!espConnection
  });
});

// ================= HELPER GET KE ESP32 =================
function espGet(path, res, okPayload) {
  const url = `http://${ESP_HOST}:${ESP_PORT}${path}`;
  console.log("Proxy GET ->", url);

  http
    .get(url, (resp) => {
      resp.on("data", () => {});
      resp.on("end", () => res.json(okPayload));
    })
    .on("error", (err) => {
      console.error(`Error ${path}:`, err.message);
      res.status(500).json({ status: "error", error: err.message });
    });
}

// ================= API =================
app.post("/api/led/on", (req, res) =>
  espGet("/led/on", res, { status: "ok", led: "on" })
);

app.post("/api/led/off", (req, res) =>
  espGet("/led/off", res, { status: "ok", led: "off" })
);

app.post("/api/forceframe", (req, res) =>
  espGet("/forceframe", res, { status: "ok" })
);

app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    esp: `http://${ESP_HOST}:${ESP_PORT}`,
    streamProxy: "/stream",
  });
});

// ================= START SERVER =================
app.listen(PORT, () => {
  console.log(`Server jalan di http://0.0.0.0:${PORT}`);
  console.log(`ESP32-CAM: http://${ESP_HOST}:${ESP_PORT}`);
  console.log(`Proxy stream: http://0.0.0.0:${PORT}/stream`);
});
