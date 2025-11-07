import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { MOCK_TRENDING_TOPICS } from '../constants';
import type { TrendingTopic, NewsArticle } from '../types';
import NewsCard from '../components/NewsCard';
import { TopicIcon, ViewAllIcon, ShowLessIcon } from '../components/icons/MoreIcons';
import { fetchLatestArticles } from '../services/newsService';
import { useUser } from '../contexts/UserContext';

interface TrendCluster extends TrendingTopic {
  momentumLabel: string;
  accent: string;
}

const TOPIC_IMAGE_FALLBACKS: Record<string, string> = {
  Geopolitics: 'https://images.unsplash.com/photo-1524504388940-b1c1722653e1?auto=format&fit=crop&w=1260&q=80',
  Economics: 'https://images.unsplash.com/photo-1520607162513-77705c0f0d4a?auto=format&fit=crop&w=1260&q=80',
  Technology: 'https://images.unsplash.com/photo-1518770660439-4636190af475?auto=format&fit=crop&w=1260&q=80',
  Health: 'https://images.unsplash.com/photo-1586773860418-d37222d8fce3?auto=format&fit=crop&w=1260&q=80',
  Space: 'https://images.unsplash.com/photo-1446776811953-b23d57bd21aa?auto=format&fit=crop&w=1260&q=80',
  Arts: 'https://images.unsplash.com/photo-1460661419201-fd4cecdf8a8b?auto=format&fit=crop&w=1260&q=80',
  Sustainability: 'https://images.unsplash.com/photo-1469474968028-56623f02e42e?auto=format&fit=crop&w=1260&q=80',
  Finance: 'https://images.unsplash.com/photo-1556740749-887f6717d7e4?auto=format&fit=crop&w=1260&q=80',
  Global: 'https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=1260&q=80',
};

const TOPIC_KEYWORD_FALLBACKS: Record<string, string[]> = {
  Geopolitics: ['geopolitic', 'policy', 'election', 'conflict', 'diplom', 'nato'],
  Economics: ['econom', 'market', 'finance', 'trade', 'inflation', 'gdp', 'supply chain'],
  Technology: ['tech', 'ai', 'robot', 'software', 'chip', 'cyber'],
  Health: ['health', 'medical', 'vaccine', 'biotech', 'pharma'],
  Space: ['space', 'lunar', 'mars', 'nasa', 'satellite'],
  Arts: ['art', 'culture', 'design', 'creative', 'museum'],
  Sustainability: ['climate', 'carbon', 'energy', 'renewable', 'sustain'],
  Finance: ['crypto', 'bank', 'fintech', 'defi', 'investment'],
  Global: ['global', 'world', 'international'],
};

const topicImageMap = {
  ...Object.fromEntries(MOCK_TRENDING_TOPICS.map(topic => [topic.name, topic.imageUrl])),
  ...TOPIC_IMAGE_FALLBACKS,
};

const FALLBACK_TOPIC_IMAGE = TOPIC_IMAGE_FALLBACKS.Global;

const resolveTopicImage = (topicName: string): string => {
  if (!topicName) {
    return FALLBACK_TOPIC_IMAGE;
  }

  const directMatch = topicImageMap[topicName];
  if (directMatch) {
    return directMatch;
  }

  const normalized = topicName.toLowerCase();
  const keywordMatch = Object.entries(TOPIC_KEYWORD_FALLBACKS).find(([, keywords]) =>
    keywords.some(keyword => normalized.includes(keyword)),
  );

  if (keywordMatch) {
    const fallback = TOPIC_IMAGE_FALLBACKS[keywordMatch[0]];
    if (fallback) {
      return fallback;
    }
  }

  return FALLBACK_TOPIC_IMAGE;
};

// Lightweight ranking heuristic to surface how dominant each theme is in the live feed.
const buildMomentumLabel = (position: number, share: number): string => {
  if (position === 0) {
    return `▲ ${Math.round(share * 100)}% share of coverage`; // Highlight dominant theme
  }
  if (share > 0.2) {
    return '▲ Accelerating';
  }
  if (share > 0.1) {
    return '➔ Holding steady';
  }
  return '▼ Cooling';
};

const createAccent = (index: number): string => {
  const palette = ['from-cyan-500/30 to-blue-500/30', 'from-purple-500/30 to-pink-500/30', 'from-emerald-500/30 to-lime-500/30'];
  return palette[index % palette.length];
};

const Trends: React.FC = () => {
  const [topics, setTopics] = useState<TrendingTopic[]>([]);
  const [articles, setArticles] = useState<NewsArticle[]>([]);
  const [showAllTopics, setShowAllTopics] = useState(false);
  const [activeTopic, setActiveTopic] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const { insights, manualTopics } = useUser();

  useEffect(() => {
    let cancelled = false;

    const loadTrendingContent = async () => {
      try {
        setIsLoading(true);
        const latest = await fetchLatestArticles(40);
        if (cancelled) {
          return;
        }

        setArticles(latest);

        const counts = new Map<string, number>();
        latest.forEach(article => {
          const topic = article.topic || 'Global';
          counts.set(topic, (counts.get(topic) ?? 0) + 1);
        });

        const computedTopics: TrendingTopic[] = Array.from(counts.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 12)
          .map(([name, count], index) => ({
            id: `trend-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${index}`,
            name,
            articleCount: count,
            imageUrl: resolveTopicImage(name),
          }));

        if (computedTopics.length) {
          setTopics(computedTopics);
        } else {
          setTopics(MOCK_TRENDING_TOPICS.slice(0, 12));
        }
      } catch (error) {
        console.warn('Unable to load trending content', error);
        if (!cancelled) {
          setTopics(MOCK_TRENDING_TOPICS.slice(0, 12));
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    loadTrendingContent();

    return () => {
      cancelled = true;
    };
  }, []);

  const totalTopicCoverage = useMemo(() => {
    return topics.reduce((acc, topic) => acc + topic.articleCount, 0) || 1;
  }, [topics]);

  const trendClusters: TrendCluster[] = useMemo(() => {
    return topics.map((topic, index) => ({
      ...topic,
      imageUrl: topic.imageUrl || resolveTopicImage(topic.name),
      momentumLabel: buildMomentumLabel(index, topic.articleCount / totalTopicCoverage),
      accent: createAccent(index),
    }));
  }, [topics, totalTopicCoverage]);

  const filteredArticles = useMemo(() => {
    if (!activeTopic) {
      return articles.slice(0, 12);
    }
    return articles.filter(article => article.topic === activeTopic).slice(0, 12);
  }, [activeTopic, articles]);

  const heroHeadline = useMemo(() => {
    if (activeTopic) {
      return `${activeTopic} — Live Signals`;
    }
    const leadTopic = trendClusters[0]?.name;
    return leadTopic ? `${leadTopic} is setting the agenda` : 'Global trend intelligence';
  }, [activeTopic, trendClusters]);

  const heroSubtitle = useMemo(() => {
    if (activeTopic) {
      return 'A curated briefing on the stories shaping this topic in real time.';
    }
    return insights?.readingPattern
      ? `Curated for a ${insights.readingPattern.toLowerCase()} — stay ahead of market-shaping stories.`
      : 'Stay sharp with momentum indicators, live coverage, and expert picks in one view.';
  }, [activeTopic, insights]);

  const quickStats = useMemo(() => {
    const totalTopics = topics.length;
    const totalArticles = articles.length;
    const pinnedFocus = manualTopics.length;
    const leadMomentum = trendClusters[0]?.momentumLabel ?? 'Monitoring movement';
    return [
      { label: 'Tracked themes', value: totalTopics || '—' },
      { label: 'Live stories', value: totalArticles || '—' },
      { label: 'Pinned focus', value: pinnedFocus || '—' },
      { label: 'Momentum signal', value: leadMomentum },
    ];
  }, [articles.length, manualTopics.length, topics.length, trendClusters]);

  const visibleTopics = showAllTopics ? trendClusters : trendClusters.slice(0, 6);

  const handleTopicToggle = useCallback(
    (topicName: string) => {
      setActiveTopic(prev => (prev === topicName ? null : topicName));
    },
    [],
  );

  return (
    <div className="min-h-screen w-full overflow-y-auto bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 p-6 md:p-10">
      <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-10">
        <section className="relative overflow-hidden rounded-3xl border border-slate-800/60 bg-slate-900/70 p-8 shadow-[0_30px_60px_-35px_rgba(59,130,246,0.45)]">
          <div className="absolute inset-0 bg-gradient-to-r from-blue-500/10 via-transparent to-purple-500/20" aria-hidden="true"></div>
          <div className="absolute -top-24 -left-16 h-72 w-72 rounded-full bg-blue-500/15 blur-3xl" aria-hidden="true"></div>
          <div className="relative z-10 grid gap-8 lg:grid-cols-[minmax(0,2fr)_minmax(280px,1fr)]">
            <div className="flex flex-col gap-6">
              <p className="text-xs font-semibold uppercase tracking-[0.28em] text-blue-300/80">Trend Intelligence Hub</p>
              <h1 className="text-3xl font-bold text-white md:text-4xl lg:text-5xl">{heroHeadline}</h1>
              <p className="max-w-2xl text-sm text-slate-300 md:text-base">{heroSubtitle}</p>
              <div className="flex flex-wrap gap-3">
                <a
                  href="#/dashboard"
                  className="inline-flex items-center gap-2 rounded-full border border-blue-400/60 bg-blue-500/10 px-5 py-2 text-sm font-semibold text-blue-200 transition-transform hover:scale-105 hover:border-blue-300/80 hover:text-blue-100"
                >
                  View personalized briefing
                </a>
                <a
                  href="#/forecast"
                  className="inline-flex items-center gap-2 rounded-full border border-slate-700/70 bg-slate-800/60 px-5 py-2 text-sm font-semibold text-slate-200 transition-transform hover:scale-105 hover:text-white"
                >
                  Open scenario planner
                </a>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              {quickStats.map(stat => (
                <div key={stat.label} className="rounded-2xl border border-slate-700/50 bg-slate-900/70 p-4">
                  <p className="text-xs uppercase tracking-wide text-slate-400">{stat.label}</p>
                  <p className="mt-2 text-xl font-semibold text-white">{stat.value}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="space-y-6">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div>
              <h2 className="text-lg font-semibold text-white md:text-2xl">Top Trending Topics</h2>
              <p className="text-xs text-slate-400 md:text-sm">Momentum indicators across {topics.length || '—'} tracked themes.</p>
            </div>
            <button
              onClick={() => setShowAllTopics(prev => !prev)}
              className="flex items-center gap-2 rounded-full border border-slate-700/70 bg-slate-800/60 px-5 py-2 text-sm font-semibold text-slate-300 transition-colors hover:border-blue-400/60 hover:text-white"
            >
              {showAllTopics ? <ShowLessIcon /> : <ViewAllIcon />}
              <span>{showAllTopics ? 'Show less' : 'View all'}</span>
            </button>
          </div>

          {isLoading ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }).map((_, index) => (
                <div key={index} className="h-48 w-full animate-pulse rounded-3xl border border-slate-800/60 bg-slate-900/70" />
              ))}
            </div>
          ) : visibleTopics.length ? (
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
              {visibleTopics.map(topic => (
                <button
                  key={topic.id}
                  onClick={() => handleTopicToggle(topic.name)}
                  className={`group relative overflow-hidden rounded-3xl border border-slate-800/60 bg-slate-900/70 text-left transition-transform hover:-translate-y-1 hover:border-blue-400/60 ${
                    activeTopic === topic.name ? 'border-blue-400/60 shadow-[0_20px_40px_-30px_rgba(59,130,246,0.7)]' : ''
                  }`}
                >
                  <div className={`absolute inset-0 bg-gradient-to-br ${topic.accent} opacity-0 transition-opacity group-hover:opacity-100`} aria-hidden="true"></div>
                  <img
                    src={topic.imageUrl}
                    alt={topic.name}
                    className="h-40 w-full object-cover opacity-80 transition-transform duration-500 group-hover:scale-105"
                  />
                  <div className="relative flex flex-col gap-3 p-5">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-blue-300/70">
                      <TopicIcon />
                      {topic.name}
                    </div>
                    <h3 className="text-xl font-semibold text-white">{topic.articleCount} articles</h3>
                    <p className="text-xs text-slate-300">{topic.momentumLabel}</p>
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <span>{activeTopic === topic.name ? 'Tap to reset view' : 'Tap to focus feed'}</span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div className="rounded-3xl border border-slate-800/60 bg-slate-900/70 p-6 text-sm text-slate-400">Live topics will surface as soon as new coverage arrives.</div>
          )}
        </section>

        <section className="space-y-6">
          <div className="flex flex-col gap-2">
            <h2 className="text-lg font-semibold text-white md:text-2xl">Trending Articles</h2>
            <p className="text-xs text-slate-400 md:text-sm">
              {activeTopic ? `Focused view on ${activeTopic}. Select the topic again to broaden the feed.` : 'Selected signals across priority coverage areas.'}
            </p>
          </div>

          <div className="space-y-6">
            {filteredArticles.length ? (
              filteredArticles.map((article, index) => (
                <NewsCard key={article.id} article={article} index={index} />
              ))
            ) : (
              <div className="rounded-3xl border border-slate-800/60 bg-slate-900/70 px-6 py-10 text-center text-sm text-slate-400">
                No live coverage for this topic yet. Try another selection or return in a moment.
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};

export default Trends;