/** Pi域内部配置存储；不暴露配置读取RPC，不供二丫继承。 */
export interface ProviderConfigStore {
  get(providerId: string): unknown;
  set(providerId: string, config: unknown): void;
}
