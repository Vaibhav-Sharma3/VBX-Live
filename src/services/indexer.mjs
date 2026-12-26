import { crawlCompleteProviderCatalog } from './ott.mjs';

const INDEX_FRESH_MS = 6 * 60 * 60 * 1000;

/**
 * Manages background, account-scoped OTT catalog indexing with cancellation,
 * rate-limit pacing, deduplication, and SQLite persistence.
 */
export class OttIndexer {
  constructor(store, onEvent = () => {}, deps = {}) {
    this.store = store;
    this.onEvent = onEvent;
    this.crawlProvider = typeof deps.crawlProvider === 'function' ? deps.crawlProvider : crawlCompleteProviderCatalog;
    this.activeRun = null;
    this.pausedUntil = 0;
    this.status = {
      running: false,
      pausedForPlayback: false,
      accountId: '',
      currentProvider: '',
      completedProviders: 0,
      totalProviders: 0,
      totalItemsIndexed: 0,
      lastError: ''
    };
  }

  pauseForPlayback(ms = 12_000) {
    if (ms <= 0) { this.pausedUntil = 0; return; }
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
    if (this.status.running && !this.status.pausedForPlayback) {
      this.status.pausedForPlayback = true;
      this.onEvent('index-status', this.getStatus());
    }
  }

  async waitIfPaused(signal) {
    while (Date.now() < this.pausedUntil) {
      if (signal?.aborted) return;
      const waitMs = Math.min(1000, this.pausedUntil - Date.now());
      await new Promise((r) => setTimeout(r, Math.max(50, waitMs)));
    }
    if (this.status.pausedForPlayback) {
      this.status.pausedForPlayback = false;
      if (this.status.running) this.onEvent('index-status', this.getStatus());
    }
  }

  getStatus() {
    return { ...this.status };
  }

  cancel() {
    if (this.activeRun) {
      this.activeRun.abort();
      this.activeRun = null;
    }
    this.status.running = false;
  }

  async syncAll(accountId, auth, providers, { force = false } = {}) {
    if (!providers?.length || !accountId) return this.getStatus();
    if (this.status.running && this.status.accountId === accountId && !force) {
      return this.getStatus();
    }
    this.cancel();

    const controller = new AbortController();
    this.activeRun = controller;
    const targets = providers.filter((p) => p.hasCatalogId || /^\d+$/.test(String(p.providerId)));

    this.status = {
      running: true,
      accountId,
      currentProvider: '',
      completedProviders: 0,
      totalProviders: targets.length,
      totalItemsIndexed: 0,
      lastError: ''
    };
    this.onEvent('index-status', this.getStatus());

    try {
      for (const prov of targets) {
        if (controller.signal.aborted) break;
        await this.waitIfPaused(controller.signal);
        if (controller.signal.aborted) break;
        const cached = this.store.getProviderCatalogCount(accountId, prov.providerId);
        if (!force && cached.count > 0 && Date.now() - cached.updatedAt < INDEX_FRESH_MS) {
          this.status.completedProviders++;
          this.status.totalItemsIndexed += cached.count;
          this.onEvent('index-status', this.getStatus());
          continue;
        }

        this.status.currentProvider = prov.name;
        this.onEvent('index-status', this.getStatus());

        try {
          const res = await this.crawlProvider(auth, prov.providerId, {
            providerName: prov.name,
            limit: 30,
            maxPagesPerQuery: 150,
            signal: controller.signal,
            waitIfPaused: (sig) => this.waitIfPaused(sig),
            onProgress: (p) => {
              this.onEvent('index-progress', {
                providerId: prov.providerId,
                providerName: prov.name,
                slice: p.slice,
                page: p.page,
                providerItems: p.totalUnique
              });
            }
          });
          if (!controller.signal.aborted && res.items.length > 0) {
            await this.waitIfPaused(controller.signal);
            if (!controller.signal.aborted) {
              this.store.upsertCatalogItems(accountId, prov.providerId, res.items);
            }
          }
          this.status.totalItemsIndexed += res.items.length;
        } catch (err) {
          if (err.authError) throw err;
          this.status.lastError = `${prov.name}: ${err.message}`;
        }

        this.status.completedProviders++;
        this.onEvent('index-status', this.getStatus());
      }
    } finally {
      if (this.activeRun === controller) {
        this.activeRun = null;
        this.status.running = false;
        this.status.currentProvider = '';
        this.onEvent('index-status', this.getStatus());
      }
    }
    return this.getStatus();
  }
}
