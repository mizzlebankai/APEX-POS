import { app, BrowserWindow, net, protocol, shell } from "electron";
import electronUpdater from "electron-updater";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const { autoUpdater } = electronUpdater;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

protocol.registerSchemesAsPrivileged([
  {
    scheme: "apex-app",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

app.setAppUserModelId("com.apexlabs.pos");
app.setAsDefaultProtocolClient("apex-pos");

let mainWindow = null;

function webRoot() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "apex-web")
    : path.resolve(__dirname, "../../web/dist");
}

function loadApp(callbackUrl = "") {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  const indexPath = path.join(webRoot(), "index.html");
  if (!existsSync(indexPath)) {
    mainWindow.loadURL(
      "data:text/html;charset=utf-8," +
        encodeURIComponent(
          "<main style='font-family:sans-serif;padding:32px'><h1>APEX POS build not found</h1><p>Build the web workspace before opening the desktop app.</p></main>",
        ),
    );
    return;
  }

  const url = new URL("apex-app://app/index.html");
  if (callbackUrl) {
    const callback = new URL(callbackUrl);
    if (callback.search) url.search = callback.search;
    if (callback.hash) url.hash = callback.hash;
  }
  void mainWindow.loadURL(url.toString());
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 390,
    minHeight: 700,
    backgroundColor: "#f4f7fb",
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.cjs"),
      sandbox: true,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  loadApp();
}

function checkForUpdates() {
  if (!app.isPackaged) return;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("error", (error) => {
    console.error("Desktop update check failed:", error);
  });
  void autoUpdater.checkForUpdatesAndNotify().catch((error) => {
    console.error("Desktop update check failed:", error);
  });
}

function handleProtocolUrl(url) {
  if (!url || !url.startsWith("apex-pos://")) return;
  if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
    loadApp(url);
  }
}

app.on("second-instance", (_event, argv) => {
  const callback = argv.find((arg) => arg.startsWith("apex-pos://"));
  handleProtocolUrl(callback);
});

app.on("open-url", (_event, url) => {
  _event.preventDefault();
  handleProtocolUrl(url);
});

app.whenReady().then(() => {
  protocol.handle("apex-app", (request) => {
    const requestUrl = new URL(request.url);
    const pathname =
      requestUrl.pathname === "/" ? "/index.html" : requestUrl.pathname;
    const relativePath = decodeURIComponent(pathname).replace(/^\/+/, "");
    const requestedPath = path.resolve(webRoot(), relativePath);
    const root = path.resolve(webRoot());

    if (requestedPath !== root && !requestedPath.startsWith(`${root}${path.sep}`)) {
      return new Response("Not found", { status: 404 });
    }

    if (!existsSync(requestedPath)) {
      return net.fetch(pathToFileURL(path.join(root, "index.html")).toString());
    }

    return net.fetch(pathToFileURL(requestedPath).toString());
  });

  checkForUpdates();
  createWindow();
  const callback = process.argv.find((arg) => arg.startsWith("apex-pos://"));
  handleProtocolUrl(callback);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
