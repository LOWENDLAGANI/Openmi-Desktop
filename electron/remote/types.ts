export type TunnelState = 'off' | 'downloading' | 'starting' | 'connected' | 'error';

export interface RemoteStatus {
  running: boolean;
  port: number;
  bindHost: string;
  deviceId: string;
  deviceName: string;
  urls: string[];
  lanUrls: string[];
  tunnelUrl: string | null;
  tunnelState: TunnelState;
  tunnelError: string | null;
  cloudSynced: boolean;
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
