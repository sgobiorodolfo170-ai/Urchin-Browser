/** 仅Electron主进程在ready后使用；当前只开放Windows DPAPI离线维护。 */
import { ElectronSafeStorage } from './electron-safe-storage';
import type { PiUpgradeCrypto } from './pi-upgrade-secret-execute';

export class ElectronPiUpgradeCrypto extends ElectronSafeStorage implements PiUpgradeCrypto {
  async isOsProtectionAvailable(): Promise<boolean> {
    return process.platform === 'win32' && (await this.isEncryptionAvailable());
  }
}
