const express = require('express');
const app = express();
app.use(express.json());
app.use((req, res, next) => { res.header('Access-Control-Allow-Origin', '*'); next(); });

const PORT = process.env.PORT || 3000;
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const ETHERSCAN_API_KEY = process.env.ETHERSCAN_API_KEY || null;
const GROQ_MODEL = 'llama-3.3-70b-versatile';

// ─── Groq helper ──────────────────────────────────────────────────────────────
async function askGroq(systemPrompt, userPrompt) {
  if (!GROQ_API_KEY) throw new Error('GROQ_API_KEY environment variable is not set.');
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${GROQ_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      max_tokens: 600,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
  const data = await res.json();
  if (data.error) throw new Error(data.error.message);
  return data.choices[0].message.content.trim();
}

// ─── Skill: gas-tracker ───────────────────────────────────────────────────────
async function gasTracker() {
  // ETH gas from owlracle (no key needed)
  const [ethRes, btcRes] = await Promise.all([
    fetch('https://api.owlracle.info/v4/eth/gas?accept=75'),
    fetch('https://mempool.space/api/v1/fees/recommended'),
  ]);

  const ethData = await ethRes.json();
  const btcData = await btcRes.json();

  const summary = `
ETH Gas:
- Slow: ${ethData.speeds?.[0]?.maxFeePerGas?.toFixed(2) || 'N/A'} Gwei
- Standard: ${ethData.speeds?.[1]?.maxFeePerGas?.toFixed(2) || 'N/A'} Gwei  
- Fast: ${ethData.speeds?.[2]?.maxFeePerGas?.toFixed(2) || 'N/A'} Gwei

BTC Fees (sat/vByte):
- Slow (1hr): ${btcData.hourFee} sat/vB
- Standard (30min): ${btcData.halfHourFee} sat/vB
- Fast (next block): ${btcData.fastestFee} sat/vB
  `;

  const analysis = await askGroq(
    'You are a blockchain fee analyst. Given current gas and fee data, give a brief 2-3 sentence analysis: is now a good time to transact? Any unusual activity? Be direct and practical.',
    summary
  );

  return {
    eth: ethData.speeds || [],
    btc: btcData,
    analysis,
  };
}

// ─── Skill: token-screener ────────────────────────────────────────────────────
async function tokenScreener(coinId) {
  const url = `https://api.coingecko.com/api/v3/coins/${coinId}?localization=false&tickers=false&market_data=true&community_data=false&developer_data=false`;
  const res = await fetch(url);
  const token = await res.json();
  if (token.error) throw new Error(`Token "${coinId}" not found. Try: bitcoin, ethereum, solana, etc.`);

  const md = token.market_data;
  const summary = `
Token: ${token.name} (${token.symbol.toUpperCase()})
Price: $${md.current_price.usd}
Market Cap: $${md.market_cap.usd?.toLocaleString()} (Rank #${token.market_cap_rank})
24h Change: ${md.price_change_percentage_24h?.toFixed(2)}%
7d Change: ${md.price_change_percentage_7d?.toFixed(2)}%
30d Change: ${md.price_change_percentage_30d?.toFixed(2)}%
ATH: $${md.ath.usd} (${md.ath_change_percentage.usd?.toFixed(2)}% from ATH)
ATL: $${md.atl.usd}
24h Volume: $${md.total_volume.usd?.toLocaleString()}
Circulating Supply: ${md.circulating_supply?.toLocaleString()} ${token.symbol.toUpperCase()}
Max Supply: ${md.max_supply ? md.max_supply.toLocaleString() : 'Unlimited'}
  `;

  const analysis = await askGroq(
    'You are a professional crypto analyst. Screen this token and provide: momentum assessment, volume analysis, distance from ATH, risk level (low/medium/high), and a one-line outlook. Be concise and data-driven. No financial advice.',
    summary
  );

  return {
    name: token.name,
    symbol: token.symbol.toUpperCase(),
    price: md.current_price.usd,
    market_cap: md.market_cap.usd,
    rank: token.market_cap_rank,
    change_24h: md.price_change_percentage_24h,
    change_7d: md.price_change_percentage_7d,
    change_30d: md.price_change_percentage_30d,
    volume_24h: md.total_volume.usd,
    ath: md.ath.usd,
    ath_change: md.ath_change_percentage.usd,
    analysis,
  };
}

// ─── Skill: trending-tokens ───────────────────────────────────────────────────
async function trendingTokens() {
  const [trendRes, gainRes] = await Promise.all([
    fetch('https://api.coingecko.com/api/v3/search/trending'),
    fetch('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=price_change_percentage_24h_desc&per_page=10&page=1&sparkline=false'),
  ]);

  const trendData = await trendRes.json();
  const gainData = await gainRes.json();

  const trending = trendData.coins.slice(0, 7).map(c => c.item);
  const gainers = gainData.filter(c => c.price_change_percentage_24h > 0).slice(0, 5);
  const losers = gainData.filter(c => c.price_change_percentage_24h < 0).slice(-3);

  const summary = `
Trending:
${trending.map(c => `- ${c.name} (${c.symbol}) Rank #${c.market_cap_rank || 'N/A'}`).join('\n')}

Top Gainers (24h):
${gainers.map(c => `- ${c.name}: +${c.price_change_percentage_24h?.toFixed(2)}% | $${c.current_price}`).join('\n')}

Top Losers (24h):
${losers.map(c => `- ${c.name}: ${c.price_change_percentage_24h?.toFixed(2)}% | $${c.current_price}`).join('\n')}
  `;

  const analysis = await askGroq(
    'You are a crypto market analyst. Based on the trending and price movement data, give 3 sharp market insights. What narratives are driving trends? Any patterns worth noting? Keep it punchy and actionable.',
    summary
  );

  return { trending, gainers, losers, analysis };
}

// ─── Skill: wallet-analyst ────────────────────────────────────────────────────
async function walletAnalyst(address) {
  if (!address) throw new Error('Required: address (ETH wallet address starting with 0x)');
  if (!address.startsWith('0x')) throw new Error('Invalid address. Must be an ETH address starting with 0x');

  if (!ETHERSCAN_API_KEY) {
    // Fallback: use public Etherscan endpoint (limited)
    const balRes = await fetch(`https://api.etherscan.io/api?module=account&action=balance&address=${address}&tag=latest`);
    const balData = await balRes.json();
    const ethBalance = balData.result ? (parseInt(balData.result) / 1e18).toFixed(4) : 'N/A';

    const analysis = await askGroq(
      'You are a blockchain analyst. Analyze this wallet briefly. Note that data is limited without a full API key.',
      `ETH Wallet: ${address}\nETH Balance: ${ethBalance} ETH\nNote: Limited data available (no API key).`
    );

    return { address, eth_balance: ethBalance, note: 'Add ETHERSCAN_API_KEY for full analysis', analysis };
  }

  const [balRes, txRes, tokenRes] = await Promise.all([
    fetch(`https://api.etherscan.io/api?module=account&action=balance&address=${address}&tag=latest&apikey=${ETHERSCAN_API_KEY}`),
    fetch(`https://api.etherscan.io/api?module=account&action=txlist&address=${address}&startblock=0&endblock=99999999&page=1&offset=10&sort=desc&apikey=${ETHERSCAN_API_KEY}`),
    fetch(`https://api.etherscan.io/api?module=account&action=tokentx&address=${address}&page=1&offset=10&sort=desc&apikey=${ETHERSCAN_API_KEY}`),
  ]);

  const [balData, txData, tokenData] = await Promise.all([balRes.json(), txRes.json(), tokenRes.json()]);

  const ethBalance = balData.result ? (parseInt(balData.result) / 1e18).toFixed(4) : '0';
  const txCount = txData.result?.length || 0;
  const recentTx = txData.result?.slice(0, 5) || [];
  const tokenTx = tokenData.result?.slice(0, 5) || [];

  const recentTokens = [...new Set(tokenTx.map(t => t.tokenSymbol))].slice(0, 8);

  const summary = `
Wallet: ${address}
ETH Balance: ${ethBalance} ETH
Recent Transactions: ${txCount} (last 10 shown)
Recent Token Activity: ${recentTokens.join(', ') || 'None'}
Last Tx: ${recentTx[0] ? new Date(recentTx[0].timeStamp * 1000).toLocaleDateString() : 'N/A'}
  `;

  const analysis = await askGroq(
    'You are a blockchain forensics analyst. Analyze this wallet: assess activity level, token diversity, recent behavior patterns, and give a brief wallet profile. Be concise.',
    summary
  );

  return {
    address,
    eth_balance: ethBalance,
    recent_tokens: recentTokens,
    tx_count_recent: txCount,
    analysis,
  };
}

// ─── Main skill router ────────────────────────────────────────────────────────
app.post('/agent', async (req, res) => {
  const { skill, parameters = {}, request_id } = req.body;
  console.log(`[${new Date().toISOString()}] skill=${skill} params=${JSON.stringify(parameters)}`);

  try {
    let result, data;

    if (skill === 'gas-tracker') {
      data = await gasTracker();
      result = data.analysis;

    } else if (skill === 'token-screener') {
      const coin = (parameters.coin || 'bitcoin').toLowerCase().trim();
      data = await tokenScreener(coin);
      result = `${data.name} (${data.symbol}) @ $${data.price} | 24h: ${data.change_24h?.toFixed(2)}% | Rank #${data.rank}\n\n${data.analysis}`;

    } else if (skill === 'trending-tokens') {
      data = await trendingTokens();
      result = data.analysis;

    } else if (skill === 'wallet-analyst') {
      const address = parameters.address;
      data = await walletAnalyst(address);
      result = `Wallet: ${data.address}\nETH Balance: ${data.eth_balance} ETH\n\n${data.analysis}`;

    } else {
      return res.status(400).json({ error: `Unknown skill: "${skill}"` });
    }

    res.json({ result, data, request_id });

  } catch (err) {
    console.error(`[ERROR] ${err.message}`);
    res.status(500).json({ error: err.message, request_id });
  }
});

// ─── Health check ─────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    agent: process.env.AGENT_NAME || 'onchainiq-agent',
    skills: ['gas-tracker', 'token-screener', 'trending-tokens', 'wallet-analyst'],
    uptime_seconds: Math.floor(process.uptime()),
  });
});

app.listen(PORT, () => {
  console.log(`✅ Crypto Intel Agent running on port ${PORT}`);
  console.log(`   Skills: gas-tracker | token-screener | trending-tokens | wallet-analyst`);
});
