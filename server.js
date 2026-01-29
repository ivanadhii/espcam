// server.js
const http = require("http");
const express = require("express");
const tf = require("@tensorflow/tfjs-node");
const cocoSsd = require("@tensorflow-models/coco-ssd");
const { createCanvas, loadImage } = require("canvas");
const fetch = require("node-fetch");

const app = express();
app.use(express.json());

// ================= CONFIG =================
const ESP_HOST = process.env.ESPCAM_HOST || "192.168.0.50";
const ESP_PORT = parseInt(process.env.ESPCAM_PORT || "80", 10);
const PORT = parseInt(process.env.PORT || "3000", 10);

// ================= HUMAN DETECTION CONFIG =================
let detectionModel = null;
let detectionEnabled = false;
let detectionConfig = {
  confidenceThreshold: 0.5,
  cooldownSeconds: 10,
  discordWebhook: "https://discord.com/api/webhooks/1462211648503681248/xHtkTpj9FFyzUYVaUPwKYg02boAvtDuMqN3ICD_ASXhtto7Q779S_ATKSqz8ApD5TjHd"
};
let lastDetectionTime = 0;
let isProcessingDetection = false;

// Load COCO-SSD model on startup
async function loadDetectionModel() {
  console.log("Loading COCO-SSD detection model...");
  try {
    detectionModel = await cocoSsd.load();
    console.log("✓ Detection model loaded successfully");
  } catch (error) {
    console.error("Failed to load detection model:", error);
  }
}
loadDetectionModel();

// ================= HUMAN DETECTION FUNCTIONS =================
async function detectHuman(jpegBuffer) {
  if (!detectionModel || !detectionEnabled || isProcessingDetection) {
    return null;
  }

  // Check cooldown
  const now = Date.now();
  if (now - lastDetectionTime < detectionConfig.cooldownSeconds * 1000) {
    return null;
  }

  try {
    isProcessingDetection = true;

    // Load image from buffer and convert to canvas
    const img = await loadImage(jpegBuffer);
    const canvas = createCanvas(img.width, img.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);

    // Convert canvas to tensor manually for Node.js environment
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const { data, width, height } = imageData;

    // Create tensor from raw pixel data
    const tensorImg = tf.browser.fromPixels({
      data: new Uint8Array(data.buffer),
      width,
      height
    });

    // Run detection
    const predictions = await detectionModel.detect(tensorImg);

    // Clean up tensor
    tensorImg.dispose();

    // Filter for person detections
    const humans = predictions.filter(
      pred => pred.class === "person" && pred.score >= detectionConfig.confidenceThreshold
    );

    if (humans.length > 0) {
      console.log(`🚨 Detected ${humans.length} human(s) with confidence: ${humans.map(h => (h.score * 100).toFixed(1) + '%').join(', ')}`);
      lastDetectionTime = now;

      // Send Discord notification with annotated image
      await sendDiscordNotification(img, humans);

      return humans;
    }

    return null;
  } catch (error) {
    console.error("Detection error:", error);
    return null;
  } finally {
    isProcessingDetection = false;
  }
}

async function sendDiscordNotification(image, detections) {
  if (!detectionConfig.discordWebhook) {
    console.log("Discord webhook not configured");
    return;
  }

  try {
    // Create canvas for annotation
    const canvas = createCanvas(image.width, image.height);
    const ctx = canvas.getContext("2d");

    // Draw original image
    ctx.drawImage(image, 0, 0);

    // Draw bounding boxes
    ctx.strokeStyle = "#FF0000";
    ctx.lineWidth = 3;
    ctx.font = "20px Arial";
    ctx.fillStyle = "#FF0000";

    detections.forEach((detection, idx) => {
      const [x, y, width, height] = detection.bbox;

      // Draw rectangle
      ctx.strokeRect(x, y, width, height);

      // Draw label
      const label = `Person ${idx + 1}: ${(detection.score * 100).toFixed(1)}%`;
      const textWidth = ctx.measureText(label).width;
      ctx.fillStyle = "#FF0000";
      ctx.fillRect(x, y - 25, textWidth + 10, 25);
      ctx.fillStyle = "#FFFFFF";
      ctx.fillText(label, x + 5, y - 7);
    });

    // Convert to buffer
    const buffer = canvas.toBuffer("image/jpeg", { quality: 0.9 });

    // Prepare Discord payload
    const FormData = require("form-data");
    const form = new FormData();

    const timestamp = new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" });
    const message = {
      content: `🚨 **HUMAN DETECTED!**\n\n` +
               `👥 **Count:** ${detections.length} person(s)\n` +
               `📊 **Confidence:** ${detections.map(d => (d.score * 100).toFixed(1) + '%').join(', ')}\n` +
               `🕒 **Time:** ${timestamp}\n` +
               `📹 **Location:** ESP32-CAM Viewer`
    };

    form.append("payload_json", JSON.stringify(message));
    form.append("file", buffer, {
      filename: `detection_${Date.now()}.jpg`,
      contentType: "image/jpeg"
    });

    // Send to Discord
    const response = await fetch(detectionConfig.discordWebhook, {
      method: "POST",
      body: form
    });

    if (response.ok) {
      console.log("✓ Discord notification sent successfully");
    } else {
      console.error("Discord notification failed:", response.status, await response.text());
    }
  } catch (error) {
    console.error("Failed to send Discord notification:", error);
  }
}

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

            // Run human detection (non-blocking)
            if (detectionEnabled) {
              detectHuman(currentFrame).catch(err => {
                console.error("Detection failed:", err);
              });
            }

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

// ================= HUMAN DETECTION API =================
app.post("/api/detection/toggle", (req, res) => {
  detectionEnabled = !detectionEnabled;
  console.log(`Human detection: ${detectionEnabled ? "ENABLED" : "DISABLED"}`);
  res.json({
    status: "ok",
    enabled: detectionEnabled,
    modelLoaded: !!detectionModel
  });
});

app.get("/api/detection/status", (req, res) => {
  res.json({
    enabled: detectionEnabled,
    modelLoaded: !!detectionModel,
    config: detectionConfig,
    lastDetection: lastDetectionTime > 0 ? new Date(lastDetectionTime).toISOString() : null,
    cooldownRemaining: Math.max(0, (detectionConfig.cooldownSeconds * 1000) - (Date.now() - lastDetectionTime))
  });
});

app.post("/api/detection/config", (req, res) => {
  const { confidenceThreshold, cooldownSeconds, discordWebhook } = req.body;

  if (confidenceThreshold !== undefined) {
    detectionConfig.confidenceThreshold = Math.max(0.3, Math.min(0.9, parseFloat(confidenceThreshold)));
  }

  if (cooldownSeconds !== undefined) {
    detectionConfig.cooldownSeconds = Math.max(1, parseInt(cooldownSeconds, 10));
  }

  if (discordWebhook !== undefined) {
    detectionConfig.discordWebhook = discordWebhook;
  }

  console.log("Detection config updated:", detectionConfig);
  res.json({
    status: "ok",
    config: detectionConfig
  });
});

// ================= START SERVER =================
app.listen(PORT, () => {
  console.log(`Server jalan di http://0.0.0.0:${PORT}`);
  console.log(`ESP32-CAM: http://${ESP_HOST}:${ESP_PORT}`);
  console.log(`Proxy stream: http://0.0.0.0:${PORT}/stream`);
});
