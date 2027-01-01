/// <reference types="vite/client" />

interface ApexDesktopApi {
  isDesktop: boolean;
  authRedirectUrl: string;
  platform: string;
}

interface Window {
  apexDesktop?: ApexDesktopApi;
}
