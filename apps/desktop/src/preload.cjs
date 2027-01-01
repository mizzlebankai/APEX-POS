const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld("apexDesktop", {
  isDesktop: true,
  authRedirectUrl: "apex-pos://auth/callback",
  platform: process.platform,
});
