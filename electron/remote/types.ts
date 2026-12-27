export interface RemoteStatus {
  running: boolean;
  port: number;
  bindHost: string;
  deviceName: string;
  urls: string[];
  lanUrls: string[];
  tunnelUrl: string | null;
  tunnelState: 'off' | 'starting' | 'connected' | 'error';
  tunnelError: string | null;
  connectedClients: number;
  activePtys: number;
  error: string | null;
}

export interface RemotePairingPayload {
  code: string;
  expiresAt: number;
  expiresInSeconds: number;
  urls: string[];
  connectLinks: string[];
  qrPayloadJson: string;
  qrDataUrl: string;
}

export interface RemotePtyInfo {
  id: string;
  title: string;
  command: string;
  cwd: string;
  status: 'running' | 'exited';
  pid: number;
  exitCode: number | null;
}
