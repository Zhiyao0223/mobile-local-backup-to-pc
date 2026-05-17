import express from "express";
import type { Request, Response, NextFunction } from "express";
import multer from "multer";
import cors from "cors";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = 3000;

// System Paths
const BACKUP_DIR = path.join(__dirname, "backups");
const DB_FILE = path.join(__dirname, "database.json");
const LOG_FILE = path.join(__dirname, "error.log"); // Dedicated error log file

interface PhoneFile {
  name: string;
  size: number;
  relativePath?: string;
}

interface DatabaseSchema {
  [key: string]: {
    backedUpAt: string;
    size: number;
    savedToPath: string;
  };
}

app.use(cors());
app.use(express.json({ limit: "50mb" }));
app.use(express.static(path.join(__dirname, "public")));

// Ensure critical system resources exist
if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR);
if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify({}));

const getDB = (): DatabaseSchema =>
  JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
const saveDB = (data: DatabaseSchema): void =>
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));

// Persistent file-logging helper function
const logErrorToFile = (context: string, error: any): void => {
  const timestamp = new Date().toISOString();
  const errorMessage = error instanceof Error ? error.message : String(error);
  const errorStack =
    error instanceof Error ? error.stack : "No stack trace available";

  const logEntry = `[${timestamp}] ERROR IN: ${context}\nMessage: ${errorMessage}\nStack: ${errorStack}\n-------------------------------------------------------\n`;

  // Append error strictly to the text file without blocking event loops
  fs.appendFile(LOG_FILE, logEntry, (err) => {
    if (err) console.error("⚠️ Failed writing log entries to error.log:", err);
  });
};

// Configure Multer with dynamic storage directory mapping
const storage = multer.diskStorage({
  destination: (req, _, cb) => {
    console.log("req:", JSON.stringify(req.body));
    try {
      const relativePath = req.body.folderPath || "";
      const targetDir = path.join(BACKUP_DIR, relativePath);

      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      cb(null, targetDir);
    } catch (error) {
      logErrorToFile("Multer Destination Builder", error);
      cb(error as Error, BACKUP_DIR);
    }
  },
  filename: (req, file, cb) => {
    cb(null, file.originalname);
  },
});
const upload = multer({ storage });

// Endpoint 1: The Handshake
app.post(
  "/api/check-files",
  (req: Request<{}, {}, { files: PhoneFile[] }>, res: Response) => {
    try {
      const { files } = req.body;
      const db = getDB();

      if (!files || !Array.isArray(files)) {
        return res.status(400).json({ error: "Invalid file list format." });
      }

      const missingFiles = files.filter((phoneFile: PhoneFile) => {
        const subFolder = phoneFile.relativePath || "";
        const key = `${subFolder}/${phoneFile.name}_${phoneFile.size}`;
        return !db[key];
      });

      res.json({ missingFiles });
    } catch (error) {
      logErrorToFile("POST /api/check-files Handshake", error);
      res.status(500).json({
        error: "Internal server error occurred checking manifest updates.",
      });
    }
  },
);

// Endpoint 2: File Upload Processing with Crash Protection
app.post("/api/upload", (req: Request, res: Response, next: NextFunction) => {
  // Use multer custom invocation handler to intercept processing failures cleanly
  upload.single("file")(req, res, (err) => {
    if (err) {
      logErrorToFile("Multer Middleware Multi-part parser", err);
      return res
        .status(500)
        .json({ success: false, error: "File streaming pipeline aborted." });
    }

    try {
      if (!req.file) return res.status(400).send("No file uploaded.");

      const db = getDB();
      const subFolder = req.body.folderPath || "";
      const key = `${subFolder}/${req.file.originalname}_${req.file.size}`;

      db[key] = {
        backedUpAt: new Date().toISOString(),
        size: req.file.size,
        savedToPath: path.join(subFolder, req.file.originalname),
      };
      saveDB(db);

      res.json({ success: true, message: "Saved successfully." });
    } catch (error) {
      logErrorToFile("POST /api/upload Database Commit", error);
      res.status(500).json({
        success: false,
        error: "Backup target processing failed internally.",
      });
    }
  });
});

// Global Fallback Error Handler catching rogue unhandled operations
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  logErrorToFile("Global Express Exception Fallback Catch-all", err);
  res.status(500).json({
    error: "An unhandled critical runtime operation was caught and logged.",
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`\n🚀 Error-Protected Backup Server running!`);
  console.log(`----------------------------------`);
  console.log(`Access on your PC:    http://localhost:${PORT}`);
  console.log(`----------------------------------\n`);
});
