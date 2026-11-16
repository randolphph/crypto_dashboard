import { BUNDLED_TOKEN_ICONS } from './tokenIcons';

export const CRYPTO_CATEGORY_ID = 'crypto';
export const CRYPTO_ASSET_NAMES: Record<string, string> = {
  BTC: '比特币 Bitcoin', ETH: '以太坊 Ethereum', SOL: 'Solana', BNB: '币安币',
  DOGE: '狗狗币 Dogecoin', USDT: '泰达币 Tether', USDC: 'USD Coin', XRP: '瑞波币',
};
export const CRYPTO_ASSET_SYMBOLS = Object.keys(BUNDLED_TOKEN_ICONS);
export function normalizeCryptoSymbol(value: string): string {
  const symbol = value.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._-]{0,29}$/.test(symbol)) throw new Error('请选择或填写有效的加密资产代码，例如 BTC、ETH');
  return symbol;
}
export function knownCryptoSymbol(value?: string): string | undefined {
  const symbol = value?.replace(/\([^)]+\)$/, '').trim().toUpperCase();
  return symbol && Object.hasOwn(BUNDLED_TOKEN_ICONS, symbol) ? symbol : undefined;
}
