import type { ForecastNode, ForecastOutcome, NewsArticle } from '../types';
import { fetchLatestArticles, estimateSentimentBreakdown, getSourceBias } from './newsService';
import { MOCK_FORECASTS } from '../constants';

interface ForecastEventConfig {
  id: string;
  eventName: string;
  topics: string[];
  keywords: string[];
  fallback: ForecastNode | null;
  windowSize?: number;
}

interface ForecastRequestOptions {
  scenario?: string;
}

const FORECAST_MODEL = 'gemini-2.0-flash-exp';
const FORECAST_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${FORECAST_MODEL}:generateContent`;
const FORECAST_CACHE_PREFIX = 'newsbot_forecast_';
const FORECAST_CACHE_TTL_MS = 1000 * 60 * 8; // 8 minutes
const MAX_ARTICLES_FOR_FORECAST = 8;
const DIGEST_BULLET_LIMIT = 24;

const FORECAST_EVENTS: Record<string, ForecastEventConfig> = {
  'global-chip-shortage': {
    id: 'global-chip-shortage',
    eventName: 'Global Chip Shortage',
    topics: ['Technology', 'Economics'],
    keywords: ['semiconductor', 'chip', 'supply chain', 'fab', 'manufactur', 'tsmc', 'intel', 'qualcomm', 'taiwan'],
    fallback: MOCK_FORECASTS['global-chip-shortage'] ?? null,
    windowSize: 30,
  },
};

type GeminiOutcome = {
  title?: unknown;
  probability?: unknown;
  explanation?: unknown;
};

type GeminiForecastShape = {
  eventName?: unknown;
  shortTerm?: unknown;
  mediumTerm?: unknown;
  keyDrivers?: unknown;
};

const sanitizeProbability = (value: unknown): number => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(95, Math.max(5, Math.round(value)));
  }
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) {
      return Math.min(95, Math.max(5, Math.round(parsed)));
    }
  }
  return 50;
};

const sanitizeText = (value: unknown, fallback = ''): string => {
  if (typeof value === 'string' && value.trim().length) {
    return value.trim();
  }
  return fallback;
};

const normalizeOutcome = (outcome: GeminiOutcome, fallbackTitle: string, index: number): ForecastOutcome => {
  return {
    title: sanitizeText(outcome.title, `${fallbackTitle} #${index + 1}`),
    probability: sanitizeProbability(outcome.probability),
    explanation: sanitizeText(outcome.explanation, 'Details not provided.'),
  };
};

const clampProbability = (value: number): number => {
  if (!Number.isFinite(value)) {
    return 50;
  }
  return Math.min(95, Math.max(5, Math.round(value)));
};

const extractJsonBlock = (text: string): Record<string, unknown> | null => {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) {
    return null;
  }
  try {
    return JSON.parse(match[0]);
  } catch (_error) {
    return null;
  }
};

const buildDigestLine = (article: NewsArticle): string => {
  const bullets = article.summaryBullets ?? [];
  if (bullets.length) {
    return `- ${bullets[0]}`;
  }

  const fragments = (article.summary || '').split(/(?<=[.!?])\s+/).filter(Boolean);
  const first = fragments[0] ?? article.summary ?? article.headline;
  return `- ${first}`;
};

const selectRelevantArticles = (articles: NewsArticle[], config: ForecastEventConfig): NewsArticle[] => {
  const scored = articles.map(article => {
    let score = 0;
    if (config.topics.includes(article.topic)) {
      score += 3;
    }
    const haystack = `${article.headline} ${article.summary} ${(article.summaryBullets ?? []).join(' ')}`
      .toLowerCase();
    config.keywords.forEach(keyword => {
      if (haystack.includes(keyword)) {
        score += 2;
      }
    });
    const bias = article.bias || getSourceBias(article.source);
    if (bias === 'Center' || bias === 'Center-Left' || bias === 'Center-Right') {
      score += 0.5;
    }
    const sentimentMix = estimateSentimentBreakdown(article.summary || article.fullText || '', article.sentiment);
    const volatilityScore = Math.abs(sentimentMix.positive - sentimentMix.negative) / 100;
    score += volatilityScore;
    return { article, score };
  });

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_ARTICLES_FOR_FORECAST)
    .map(entry => entry.article);
};

type ScenarioFlavor = 'trade-relief' | 'conflict-escalation' | 'tech-breakthrough' | 'none';

const classifyScenario = (scenario?: string): ScenarioFlavor => {
  if (!scenario) {
    return 'none';
  }
  const normalized = scenario.toLowerCase();
  if (normalized.includes('trade') || normalized.includes('agreement') || normalized.includes('supply chains ease')) {
    return 'trade-relief';
  }
  if (normalized.includes('conflict') || normalized.includes('war') || normalized.includes('geopolitical')) {
    return 'conflict-escalation';
  }
  if (normalized.includes('breakthrough') || normalized.includes('efficiency') || normalized.includes('innovation')) {
    return 'tech-breakthrough';
  }
  return 'none';
};

const deriveHeuristicForecast = (
  config: ForecastEventConfig,
  articles: NewsArticle[],
  scenario?: string
): ForecastNode | null => {
  if (!articles.length) {
    return null;
  }

  const breakdowns = articles.map(article =>
    estimateSentimentBreakdown(article.summary || article.fullText || article.headline, article.sentiment)
  );

  const avgPositive = breakdowns.reduce((acc, b) => acc + b.positive, 0) / breakdowns.length;
  const avgNegative = breakdowns.reduce((acc, b) => acc + b.negative, 0) / breakdowns.length;
  const avgNeutral = breakdowns.reduce((acc, b) => acc + b.neutral, 0) / breakdowns.length;
  const netSentiment = avgPositive - avgNegative;

  const keywordBuckets = {
    stress: ['shortage', 'delay', 'scarce', 'backlog', 'halt', 'rationing', 'costlier', 'shortfall'],
    relief: ['surge', 'increase', 'recover', 'stabilize', 'boost', 'expand', 'improve'],
    innovation: ['ai', 'chiplet', 'advanced', 'innovation', 'breakthrough', '3nm', '2nm', 'architecture'],
    onshoring: ['onshore', 'fab', 'foundry', 'plant', 'capacity', 'investment', 'subsidy']
  } as const;

  const countMatches = (terms: readonly string[]) => {
    const haystack = articles
      .map(article => `${article.headline} ${article.summary} ${(article.summaryBullets ?? []).join(' ')}`.toLowerCase())
      .join(' \n ');
    return terms.reduce((count, term) => (haystack.includes(term) ? count + 1 : count), 0);
  };

  const stressHits = countMatches(keywordBuckets.stress);
  const reliefHits = countMatches(keywordBuckets.relief);
  const innovationHits = countMatches(keywordBuckets.innovation);
  const onshoringHits = countMatches(keywordBuckets.onshoring);

  const scenarioFlavor = classifyScenario(scenario);

  let shortageProbability = 55 + (avgNegative - avgPositive) * 0.3 + (stressHits - reliefHits) * 5;
  let priceProbability = 50 + (avgNegative - avgPositive) * 0.25 + stressHits * 4 - reliefHits * 3;
  let onshoringProbability = 52 + avgNegative * 0.15 + onshoringHits * 6;
  let innovationProbability = 48 + avgPositive * 0.2 + innovationHits * 5;

  switch (scenarioFlavor) {
    case 'trade-relief':
      shortageProbability -= 18;
      priceProbability -= 12;
      innovationProbability += 6;
      break;
    case 'conflict-escalation':
      shortageProbability += 22;
      priceProbability += 15;
      onshoringProbability += 18;
      break;
    case 'tech-breakthrough':
      shortageProbability -= 15;
      innovationProbability += 18;
      priceProbability -= 10;
      break;
    default:
      break;
  }

  shortageProbability = clampProbability(shortageProbability);
  priceProbability = clampProbability(priceProbability);
  onshoringProbability = clampProbability(onshoringProbability);
  innovationProbability = clampProbability(innovationProbability);

  const shortTermOutcomes: ForecastOutcome[] = [
    shortageProbability >= 55
      ? {
          title: 'Supply Pressure Persists',
          probability: shortageProbability,
          explanation: `Weighted sentiment skews negative (${avgNegative.toFixed(1)}% vs ${avgPositive.toFixed(1)}% positive) across ${articles.length} chip coverage items.`,
        }
      : {
          title: 'Supply Stabilization Emerging',
          probability: shortageProbability,
          explanation: `Relief signals (${reliefHits} mentions) start offsetting shortages, with neutral tone at ${avgNeutral.toFixed(1)}%.`,
        },
    {
      title: priceProbability >= 55 ? 'Elevated Device Pricing Risk' : 'Pricing Pressure Relaxes',
      probability: priceProbability,
      explanation: `${stressHits} supply-stress references and sentiment delta ${netSentiment.toFixed(1)}pts inform near-term pricing risk.`,
    },
  ];

  const mediumTermOutcomes: ForecastOutcome[] = [
    {
      title: onshoringProbability >= 55 ? 'Acceleration of Fab Onshoring' : 'Measured Onshoring Pace',
      probability: onshoringProbability,
      explanation: `${onshoringHits} recent mentions of fab build-outs combine with ${avgNegative.toFixed(1)}% negative sentiment to influence industrial policy.`,
    },
    {
      title: innovationProbability >= 55 ? 'Next-Gen Chip Innovation Wave' : 'Incremental Architectural Gains',
      probability: innovationProbability,
      explanation: `Innovation cues (${innovationHits} signals) and positive sentiment share ${avgPositive.toFixed(1)}% guide the medium-term technology trajectory.`,
    },
  ];

  const keyDrivers = articles
    .slice(0, 4)
    .map(article => `${article.source}: ${article.headline}`)
    .filter(Boolean);

  const fallbackDrivers = keyDrivers.length ? keyDrivers : ['Monitoring supply chain commentary', 'Tracking fab investment disclosures', 'Reviewing innovation roadmaps'];

  return {
    id: config.id,
    eventName: config.eventName,
    shortTerm: shortTermOutcomes,
    mediumTerm: mediumTermOutcomes,
    keyDrivers: fallbackDrivers,
  };
};

const buildForecastPrompt = (
  config: ForecastEventConfig,
  articles: NewsArticle[],
  scenario?: string
): string => {
  const digestLines = articles.map(buildDigestLine).slice(0, DIGEST_BULLET_LIMIT).join('\n');
  const scenarioClause = scenario ? `\nScenario to consider: ${scenario}` : '';

  return [
    'You are NewsBot, an expert geopolitical and market forecaster.',
    `Event: ${config.eventName}`,
    'You will analyze the latest news signals and produce short-term (0-3 months) and medium-term (3-12 months) outlooks.',
    'Use the news bullet digest to ground your reasoning. Favor balanced, evidence-backed statements. Probabilities must be integers between 5 and 95.',
    'Return ONLY a JSON object matching this shape exactly:',
    '{',
    '  "eventName": string,',
    '  "shortTerm": [',
    '    { "title": string, "probability": number, "explanation": string },',
    '    { "title": string, "probability": number, "explanation": string }',
    '  ],',
    '  "mediumTerm": [',
    '    { "title": string, "probability": number, "explanation": string },',
    '    { "title": string, "probability": number, "explanation": string }',
    '  ],',
    '  "keyDrivers": [string, string, string]',
    '}',
    'If information is limited, still provide the best estimate and mention uncertainty in explanations.',
    scenarioClause,
    '\nNews digest:',
    digestLines || '- No recent coverage available. Base reasoning on historical patterns.',
  ].join('\n');
};

const requestGeminiForecast = async (
  prompt: string,
  apiKey: string,
  config: ForecastEventConfig
): Promise<ForecastNode | null> => {
  try {
    const response = await fetch(`${FORECAST_ENDPOINT}?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }],
          },
        ],
        safetySettings: [
          { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
          { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
          { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
          { category: 'HARM_CATEGORY_SEXUAL', threshold: 'BLOCK_NONE' },
        ],
      }),
    });

    if (!response.ok) {
      throw new Error(`Gemini forecast request failed (${response.status})`);
    }

    const payload = await response.json();
    const text = payload?.candidates?.[0]?.content?.parts?.map((part: { text?: string }) => part.text || '').join(' ');
    if (typeof text !== 'string' || text.trim().length === 0) {
      return null;
    }

    const jsonBlock = extractJsonBlock(text);
    if (!jsonBlock) {
      return null;
    }

    const parsed = jsonBlock as GeminiForecastShape;
    const shortTermRaw = Array.isArray(parsed.shortTerm) ? parsed.shortTerm : [];
    const mediumTermRaw = Array.isArray(parsed.mediumTerm) ? parsed.mediumTerm : [];
    const keyDriversRaw = Array.isArray(parsed.keyDrivers) ? parsed.keyDrivers : [];

    const shortTerm = shortTermRaw.slice(0, 2).map((item, index) => normalizeOutcome(item as GeminiOutcome, 'Short-term outcome', index));
    const mediumTerm = mediumTermRaw.slice(0, 2).map((item, index) => normalizeOutcome(item as GeminiOutcome, 'Medium-term outcome', index));

    const keyDrivers = keyDriversRaw
      .map(item => sanitizeText(item, 'Unspecified driver'))
      .filter(Boolean)
      .slice(0, 5);

    return {
      id: config.id,
      eventName: sanitizeText(parsed.eventName, 'Live Forecast'),
      shortTerm: shortTerm.length ? shortTerm : [
        { title: 'Short-term outlook unavailable', probability: 50, explanation: 'Unable to derive a confident projection.' },
      ],
      mediumTerm: mediumTerm.length ? mediumTerm : [
        { title: 'Medium-term outlook unavailable', probability: 50, explanation: 'Insufficient signals for a projection.' },
      ],
      keyDrivers: keyDrivers.length ? keyDrivers : ['Awaiting additional data.'],
    };
  } catch (error) {
    console.warn('Gemini forecast generation error:', error);
    return null;
  }
};

const readCache = (eventId: string, scenario: string | undefined): ForecastNode | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const cacheKey = `${FORECAST_CACHE_PREFIX}${eventId}_${scenario ?? 'base'}`;
    const raw = localStorage.getItem(cacheKey);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    if (typeof parsed.timestamp !== 'number' || Date.now() - parsed.timestamp > FORECAST_CACHE_TTL_MS) {
      return null;
    }
    return parsed.data ?? null;
  } catch (error) {
    console.warn('Unable to read forecast cache:', error);
    return null;
  }
};

const writeCache = (eventId: string, scenario: string | undefined, data: ForecastNode): void => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    const cacheKey = `${FORECAST_CACHE_PREFIX}${eventId}_${scenario ?? 'base'}`;
    localStorage.setItem(cacheKey, JSON.stringify({ timestamp: Date.now(), data }));
  } catch (error) {
    console.warn('Unable to persist forecast cache:', error);
  }
};

const getFallbackForecast = (eventId: string): ForecastNode | null => {
  const config = FORECAST_EVENTS[eventId];
  if (!config) {
    return null;
  }
  if (config.fallback) {
    return config.fallback;
  }
  return null;
};

export const getLiveForecast = async (
  eventId: string,
  options: ForecastRequestOptions = {}
): Promise<ForecastNode | null> => {
  const config = FORECAST_EVENTS[eventId];
  if (!config) {
    console.warn(`No forecast configuration found for event ${eventId}`);
    return null;
  }

  const scenarioKey = options.scenario?.trim() || undefined;
  const cached = readCache(eventId, scenarioKey);
  if (cached) {
    return cached;
  }

  if (typeof window === 'undefined') {
    return getFallbackForecast(eventId);
  }

  const apiKey = localStorage.getItem('gemini_api_key');
  if (!apiKey) {
    return getFallbackForecast(eventId);
  }

  try {
    const latest = await fetchLatestArticles(config.windowSize ?? 24);
    const relevant = selectRelevantArticles(latest, config);
    const prompt = buildForecastPrompt(config, relevant, scenarioKey);
    const forecast = await requestGeminiForecast(prompt, apiKey, config);
    if (forecast) {
      writeCache(eventId, scenarioKey, forecast);
      return forecast;
    }

    const heuristic = deriveHeuristicForecast(config, relevant, scenarioKey);
    if (heuristic) {
      writeCache(eventId, scenarioKey, heuristic);
      return heuristic;
    }
  } catch (error) {
    console.warn('Unable to build live forecast:', error);
  }

  const latest = await fetchLatestArticles(config.windowSize ?? 24).catch(() => [] as NewsArticle[]);
  const relevant = selectRelevantArticles(latest, config);
  const heuristic = deriveHeuristicForecast(config, relevant, scenarioKey);
  if (heuristic) {
    writeCache(eventId, scenarioKey, heuristic);
    return heuristic;
  }

  return getFallbackForecast(eventId);
};
