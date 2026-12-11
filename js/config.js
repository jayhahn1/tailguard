// TailGuard 전역 상수
export const CG_BASE = 'https://api.coingecko.com/api/v3';
export const SOLANA_RPC_URL = 'https://api.mainnet-beta.solana.com';

// CoinGecko 공개 API 스로틀: 요청 간 최소 간격
export const CG_MIN_INTERVAL_MS = 1200;

// 엔드포인트별 캐시 TTL (ms)
export const CG_CACHE_TTL_MS = Object.freeze({
  markets: 60_000,
  price: 30_000,
  trending: 300_000,
  global: 300_000,
  chart: 600_000,
  list: 24 * 3600_000,
});

// 상세 분석할 상위 보유 토큰 수 (가치 기준)
export const TOP_HOLDINGS = 20;

export const DEMO_WALLETS_URL = 'data/demo-wallets.json';

export const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const ASSOCIATED_TOKEN_PROGRAM_ID = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
