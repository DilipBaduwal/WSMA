const analyticsFallback = { totalVisits: 0, uniqueVisitors: 0 };
let catalogue = [];
let searchCatalogue = [];
let currentFilter = 'all';
let currentItem = null;
let collectionMembership = new Map();
let dialog;
let searchTimer;
let activeSearch;
let lastSearchQuery = '';
let supabaseClient = null;
let supabaseEnabled = false;
let authUser = null;
let userWatchlist = [];
let authMode = 'signin';
let authInitializationError = '';
let authInitialization = Promise.resolve();

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

function formatReleaseDate(value) {
  if (!value) return '';
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function itemKey(item) {
  return `${item.mediaType || 'movie'}:${item.id}`;
}

function imageUrl(url) {
  return url ? `/api/image?url=${encodeURIComponent(url)}` : '';
}

function placeholder() {
  return '<div class="poster-placeholder" role="img" aria-label="Poster unavailable"></div>';
}

function poster(item, className = '') {
  return item.posterUrl
    ? `<img class="${className}" src="${imageUrl(item.posterUrl)}" alt="${escapeHtml(item.title)} poster" loading="lazy" data-title-image>`
    : placeholder();
}

function releaseAndGenres(item) {
  const language = { HI: 'Hindi', EN: 'English', TA: 'Tamil', TE: 'Telugu', ML: 'Malayalam', KN: 'Kannada' }[(item.language || '').toUpperCase()] || item.language;
  const parts = [item.genres?.slice(0, 2).join(' · '), language, item.releaseLabel || formatReleaseDate(item.releaseDate)].filter(Boolean);
  return parts.length ? parts.map(escapeHtml).join(' <span>·</span> ') : 'Indian screen pick';
}

function plainMetadata(item) {
  return [item.label, item.genres?.slice(0, 2).join(' · '), item.language, formatReleaseDate(item.releaseDate)]
    .filter(Boolean)
    .join(' · ');
}

function tmdbRating(item) {
  return Number.isFinite(item.rating)
    ? `<span class="tmdb-score">★ ${item.rating.toFixed(1)}</span><span class="rating-source">TMDB · ${Number(item.ratingVotes || 0).toLocaleString()} ratings</span>`
    : '<span class="rating-source">TMDB rating unavailable</span>';
}

function releaseStatus(item) {
  if (item.releaseLabel) return item.releaseLabel;
  if (!item.releaseDate) return 'Release date TBD';
  const release = new Date(`${item.releaseDate}T00:00:00`);
  if (Number.isNaN(release.getTime())) return 'Release date TBD';
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (item.releaseDate === `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`) {
    return 'Released today';
  }
  if (release > today) {
    const days = Math.ceil((release - today) / 86400000);
    return days <= 7 ? 'Releasing this week' : 'Coming soon';
  }
  const days = Math.floor((today - release) / 86400000);
  if (days <= 14) return 'New release';
  if (days <= 120) return 'Recent release';
  return item.mediaType === 'tv' ? 'Streaming series' : 'In the catalogue';
}

function moodTags(item) {
  const genres = (item.genres || []).join(' ').toLowerCase();
  const tags = [];
  if (/comedy|family|animation|romance/.test(genres)) tags.push('feel-good');
  if (/thriller|crime|mystery|horror|action|war/.test(genres)) tags.push('dark');
  if (/family|animation/.test(genres)) tags.push('family');
  if (Number.isFinite(item.runtime) && item.runtime > 0 && item.runtime < 120) tags.push('under-two-hours');
  return tags;
}

function audienceFit(item) {
  const genres = item.genres || [];
  const moods = [];
  if (genres.some(genre => /action|adventure|science fiction|fantasy/i.test(genre))) moods.push('big-screen scale and high-stakes stories');
  if (genres.some(genre => /comedy|family|animation/i.test(genre))) moods.push('a lighter watch or a shared movie night');
  if (genres.some(genre => /romance|drama/i.test(genre))) moods.push('character-led stories and emotional drama');
  if (genres.some(genre => /thriller|crime|mystery|horror/i.test(genre))) moods.push('suspense, mysteries, and darker stories');
  return item.bestFor || (moods.length
    ? `A good fit if you enjoy ${moods.slice(0, 2).join(' or ')}.`
    : 'Explore the synopsis and genres to see if it fits your mood.');
}

function audienceCaveat(item) {
  if (item.mayNotSuit) return item.mayNotSuit;
  const genres = item.genres || [];
  if (genres.some(genre => /horror|thriller|crime/i.test(genre))) return 'May not be your pick if you want a light, low-tension watch.';
  if (genres.some(genre => /drama|romance/i.test(genre))) return 'May not be your pick if you want a fast-paced, action-led story.';
  if (genres.some(genre => /action|adventure|science fiction/i.test(genre))) return 'May not be your pick if you prefer a quiet, character-first story.';
  return 'Check the synopsis and genre mix if you are in a particular mood.';
}

function card(item) {
  const key = escapeHtml(itemKey(item));
  const title = item.displayTitle || item.title;
  return `<article class="media-card">
    <button class="card-poster" type="button" data-open-title="${key}" aria-label="See details for ${escapeHtml(title)}">
      ${poster(item)}
      <span class="type">${escapeHtml(item.label || 'MOVIE')}</span>
      <span class="release-status">${escapeHtml(releaseStatus(item))}</span>
      <span class="poster-cta">See the details ↗</span>
    </button>
    <div class="media-info">
      <div class="meta">${releaseAndGenres(item)}</div>
      <h3>${escapeHtml(title)}</h3>
      <div class="card-rating">${tmdbRating(item)}</div>
      <p class="card-description"><span class="synopsis-label">${item.description ? 'EDITORIAL NOTE' : 'TMDB SYNOPSIS'}</span>${escapeHtml(item.description || item.overview || audienceFit(item))}</p>
      <button class="card-open" type="button" data-open-title="${key}">Should you watch? <span>↗</span></button>
    </div>
  </article>`;
}

function trendCard(item, index) {
  const key = escapeHtml(itemKey(item));
  return `<button class="trend-card" type="button" data-open-title="${key}">
    <span class="rank">${String(index + 1).padStart(2, '0')}</span>
    <span class="trend-thumb">${poster(item)}</span>
    <span class="trend-copy"><b>${escapeHtml(item.title)}</b>
      <small>${releaseAndGenres(item)}<br>${tmdbRating(item)}</small>
    </span>
    <span class="trend-arrow">↗</span>
  </button>`;
}

function renderSpotlight(items) {
  const element = document.querySelector('#spotlight');
  if (!element || !items.length) return;
  const avengersDoomsday = items.find(candidate => /^avengers:\s*doomsday$/i.test(candidate.title));
  const item = avengersDoomsday || items.find(candidate => candidate.backdropUrl || candidate.posterUrl) || items[0];
  const key = escapeHtml(itemKey(item));
  const image = item.backdropUrl || item.posterUrl;
  const isAvengersDoomsday = /^avengers:\s*doomsday$/i.test(item.title);
  const spotlightTitle = item.displayTitle || item.title;
  const spotlightLabel = isAvengersDoomsday ? "TODAY'S RELEASE" : "TODAY'S SHORTLIST";
  const spotlightKicker = isAvengersDoomsday
    ? `${escapeHtml(item.label || 'MOVIE')} · THEATRICAL · 17 DEC 2026`
    : `${escapeHtml(item.label || 'MOVIE')} · ${escapeHtml(releaseStatus(item))} · ${releaseAndGenres(item)}`;
  element.innerHTML = `<article class="spotlight-card">
    ${image ? `<img class="spotlight-art" src="${imageUrl(image)}" alt="${escapeHtml(item.title)} artwork" data-title-image>` : ''}
    <div class="spotlight-shade"></div>
    <div class="spotlight-label"><span class="live-dot"></span> ${spotlightLabel}</div>
    <div class="spotlight-content">
      <span class="spotlight-kicker">${spotlightKicker}</span>
      <h2>${escapeHtml(spotlightTitle)}</h2>
      ${isAvengersDoomsday ? '<div class="release-countdown" data-release-countdown aria-label="Countdown to Avengers: Doomsday release"></div>' : ''}
      <div class="spotlight-rating">${tmdbRating(item)}</div>
      <p>${escapeHtml(item.description || item.overview || audienceFit(item))}</p>
      <button class="primary" type="button" data-open-title="${key}">Should I watch it? <span>↗</span></button>
    </div>
  </article>
  <div class="spotlight-caption"><span>Posters and ratings from TMDB</span><span>Details & audience fit <b>↗</b></span></div>`;
  if (isAvengersDoomsday) updateReleaseCountdown();
}

function updateReleaseCountdown() {
  const element = document.querySelector('[data-release-countdown]');
  if (!element) return;
  const releaseAt = new Date('2026-12-17T00:00:00+05:30').getTime();
  const update = () => {
    const remaining = Math.max(0, releaseAt - Date.now());
    const days = Math.floor(remaining / 86400000);
    const hours = Math.floor((remaining % 86400000) / 3600000);
    const minutes = Math.floor((remaining % 3600000) / 60000);
    const seconds = Math.floor((remaining % 60000) / 1000);
    element.textContent = remaining
      ? `${days}d ${hours}h ${minutes}m ${seconds}s to release`
      : 'Now releasing';
  };
  update();
  window.setInterval(update, 1000);
}

function renderCollectionTiles(collections) {
  const element = document.querySelector('#featuredCollections');
  if (!element) return;
  element.innerHTML = (collections || []).map(collection => {
    const item = collection.items?.find(title => title.backdropUrl || title.posterUrl);
    const artwork = item?.backdropUrl || item?.posterUrl;
    return `<a class="collection" href="/collections.html#${escapeHtml(collection.id)}">
      ${artwork ? `<img class="collection-art" src="${imageUrl(artwork)}" alt="" loading="lazy" data-title-image>` : placeholder()}
      <span class="collection-shade"></span>
      <span class="collection-label">HINDI FILMS / ${String(collection.items?.length || 0).padStart(2, '0')} TITLES</span>
      <span class="collection-copy"><b>${escapeHtml(collection.title)}</b><small>${escapeHtml(collection.description)}</small></span>
    </a>`;
  }).join('') || '<p class="loading-note">Hindi film collections are not available yet.</p>';
}

function renderCollectionPage(collections) {
  const element = document.querySelector('#collectionsGrid');
  if (!element) return;
  element.innerHTML = (collections || []).map(collection => `
    <section class="collection-list" id="${escapeHtml(collection.id)}">
      <div class="section-head">
        <div><div class="eyebrow">HINDI FILM COLLECTION</div><h2>${escapeHtml(collection.title)}</h2>
        <p class="collection-description">${escapeHtml(collection.description)}</p></div>
      </div>
      <div class="media-grid">${(collection.items || []).map(card).join('')}</div>
    </section>
  `).join('') || '<p class="loading-note">Hindi film collections are not available yet.</p>';
}

function visibleItems() {
  return catalogue.filter(item => {
    const key = itemKey(item);
    const isMood = ['feel-good', 'dark', 'family', 'under-two-hours'].includes(currentFilter);
    const regionalLanguages = ['TA', 'TE', 'ML', 'KN', 'BN', 'MR', 'GU', 'PA'];
    const matchesFilter = currentFilter === 'all'
      ? collectionMembership.get('tonight')?.has(key)
      : currentFilter === 'hindi'
        ? String(item.language).toUpperCase() === 'HI'
        : currentFilter === 'regional'
          ? regionalLanguages.includes(String(item.language).toUpperCase())
          : currentFilter === 'english'
            ? String(item.language).toUpperCase() === 'EN'
            : currentFilter === 'ott'
              ? item.streamingPlatforms?.length > 0
              : (isMood ? moodTags(item).includes(currentFilter) : collectionMembership.get(currentFilter)?.has(key));
    return matchesFilter;
  });
}

function renderCatalogue() {
  const element = document.querySelector('#latestGrid');
  if (!element) return;
  const items = visibleItems();
  element.innerHTML = items.length
    ? items.slice(0, 8).map(card).join('')
    : '';
  const empty = document.querySelector('#emptyState');
  if (empty) empty.hidden = items.length > 0;
}

function initDialog() {
  dialog = document.querySelector('#movieDialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'movieDialog';
    dialog.className = 'movie-dialog';
    dialog.innerHTML = '<button class="dialog-close" type="button" aria-label="Close details">×</button><div id="movieDialogContent"></div>';
    document.body.append(dialog);
  }
  dialog.querySelector('.dialog-close')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-open-title]');
    if (!button) return;
    const item = catalogue.find(candidate => itemKey(candidate) === button.dataset.openTitle);
    if (item) {
      document.querySelector('#searchResults')?.setAttribute('hidden', '');
      openTitle(item);
    }
  });
}

function showSearchMessage(message, className = '') {
  const results = document.querySelector('#searchResults');
  if (!results) return;
  results.innerHTML = `<p class="search-message ${className}" role="status">${escapeHtml(message)}</p>`;
  results.hidden = false;
}

function renderSearchResults(items) {
  const results = document.querySelector('#searchResults');
  if (!results) return;
  if (!items.length) {
    showSearchMessage("Sorry, we couldn't find that movie. We're fixing our catalogue — try another title.");
    return;
  }
  searchCatalogue = items;
  const knownItems = new Map(catalogue.map(item => [itemKey(item), item]));
  for (const item of items) knownItems.set(itemKey(item), item);
  catalogue = [...knownItems.values()];
  results.innerHTML = `<p class="search-message" role="status">TMDB results · ${items.length} ${items.length === 1 ? 'movie' : 'movies'}</p>
    ${items.map(item => `<button class="search-result" type="button" data-open-title="${escapeHtml(itemKey(item))}">
      <span class="search-result-poster">${item.posterUrl
        ? `<img src="${imageUrl(item.posterUrl)}" alt="" loading="lazy" data-title-image>`
        : '<span aria-hidden="true">🎬</span>'}</span>
      <span class="search-result-copy"><b>${escapeHtml(item.title)}</b>
        <small>${escapeHtml([item.releaseDate?.slice(0, 4), item.language, item.genres?.slice(0, 2).join(' · ')].filter(Boolean).join(' · ') || 'Movie details from TMDB')}</small>
        <span>${tmdbRating(item)}</span>
      </span>
      <span class="search-result-arrow" aria-hidden="true">↗</span>
    </button>`).join('')}`;
  results.hidden = false;
}

async function searchMovies(rawQuery, force = false) {
  const query = rawQuery.trim();
  const results = document.querySelector('#searchResults');
  if (!results) return;
  if (query.length < 2) {
    activeSearch?.abort();
    lastSearchQuery = '';
    if (query) showSearchMessage('Enter at least 2 characters to search TMDB.');
    else results.hidden = true;
    return;
  }
  if (!force && query === lastSearchQuery && !activeSearch) return;
  activeSearch?.abort();
  activeSearch = new AbortController();
  const controller = activeSearch;
  lastSearchQuery = query;
  showSearchMessage('Searching TMDB…');
  try {
    const response = await fetch(`/api/search?query=${encodeURIComponent(query)}`, { signal: controller.signal });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Search failed (${response.status})`);
    if (activeSearch !== controller) return;
    renderSearchResults(Array.isArray(data.items) ? data.items : []);
    activeSearch = null;
  } catch (error) {
    if (error.name === 'AbortError') return;
    if (activeSearch !== controller) return;
    console.error(error);
    showSearchMessage('Sorry, movie search is temporarily unavailable. Please try again shortly.', 'search-error');
    activeSearch = null;
  }
}

function localWatchlist() {
  try {
    return JSON.parse(localStorage.getItem('wos_watchlist') || '[]');
  } catch (_) {
    return [];
  }
}

function watchlist() {
  if (supabaseEnabled) return authUser ? userWatchlist : [];
  return localWatchlist();
}

function isSaved(item) {
  return watchlist().some(saved => saved.key === itemKey(item));
}

async function loadUserWatchlist() {
  if (!supabaseClient || !authUser) {
    userWatchlist = [];
    updateWatchlistCount();
    return userWatchlist;
  }
  const { data, error } = await supabaseClient
    .from('watchlist_items')
    .select('media_type,media_id,title,poster_url,release_date,genres')
    .order('created_at', { ascending: false });
  if (error) throw error;
  userWatchlist = (data || []).map(item => ({
    key: `${item.media_type}:${item.media_id}`,
    id: Number(item.media_id),
    mediaType: item.media_type,
    title: item.title,
    posterUrl: item.poster_url,
    releaseDate: item.release_date,
    genres: item.genres || []
  }));
  updateWatchlistCount();
  return userWatchlist;
}

async function toggleWatchlist(item) {
  await authInitialization;
  if (supabaseEnabled) {
    if (!supabaseClient || !authUser) {
      openAuthDialog('Sign in to save titles to your personal picks.');
      return null;
    }
    const key = itemKey(item);
    const existing = userWatchlist.some(entry => entry.key === key);
    const mediaType = item.mediaType || 'movie';
    const request = existing
      ? supabaseClient.from('watchlist_items').delete()
        .eq('media_type', mediaType).eq('media_id', item.id)
      : supabaseClient.from('watchlist_items').upsert({
        media_type: mediaType,
        media_id: item.id,
        title: item.displayTitle || item.title,
        poster_url: item.posterUrl || null,
        release_date: item.releaseDate || null,
        genres: item.genres || []
      }, { onConflict: 'user_id,media_type,media_id' });
    const { error } = await request;
    if (error) throw error;
    await loadUserWatchlist();
    return !existing;
  }

  const saved = localWatchlist();
  const key = itemKey(item);
  const existing = saved.findIndex(entry => entry.key === key);
  if (existing >= 0) saved.splice(existing, 1);
  else saved.unshift({
    key,
    id: item.id,
    mediaType: item.mediaType,
    title: item.title,
    posterUrl: item.posterUrl,
    releaseDate: item.releaseDate,
    genres: item.genres
  });
  localStorage.setItem('wos_watchlist', JSON.stringify(saved.slice(0, 100)));
  updateWatchlistCount();
  return existing < 0;
}

function updateWatchlistCount() {
  const count = document.querySelector('#watchlistCount');
  const button = document.querySelector('#watchlistButton');
  if (!count) return;
  const total = watchlist().length;
  count.textContent = total ? String(total) : '';
  if (button) button.setAttribute('aria-label', supabaseEnabled && !authUser
    ? 'Sign in to view My Picks'
    : `${total} saved ${total === 1 ? 'title' : 'titles'} in My Picks`);
}

function renderAuthStatus(message, isError = false) {
  const status = document.querySelector('#authStatus');
  if (!status) return;
  status.textContent = message;
  status.classList.toggle('auth-error', isError);
}

function renderAuthDialog(message = '') {
  const content = dialog.querySelector('#movieDialogContent');
  const isSignup = authMode === 'signup';
  content.innerHTML = `<article class="detail-sheet auth-sheet"><div class="detail-body">
    <div class="eyebrow">YOUR WHAT'S ON SCREEN ACCOUNT</div>
    <h2 id="dialogTitle">${isSignup ? 'Create account' : 'Sign in'}</h2>
    <button class="google-signin" id="googleSignInButton" type="button">Continue with Google</button>
    <div class="auth-divider"><span>or use email</span></div>
    <form class="auth-form" id="authForm">
      <label for="authEmail">Email</label>
      <input id="authEmail" name="email" type="email" autocomplete="email" required maxlength="254">
      <label for="authPassword">Password</label>
      <input id="authPassword" name="password" type="password" autocomplete="${isSignup ? 'new-password' : 'current-password'}" minlength="8" required>
      <button class="primary auth-submit" type="submit">${isSignup ? 'Create account' : 'Sign in'}</button>
      <p class="auth-status" id="authStatus" role="status">${escapeHtml(message || authInitializationError)}</p>
    </form>
    <button class="auth-mode-toggle" id="authModeToggle" type="button">${isSignup ? 'Already have an account? Sign in' : 'New here? Create an account'}</button>
  </div></article>`;
  content.querySelector('#googleSignInButton').addEventListener('click', signInWithGoogle);
  content.querySelector('#authForm').addEventListener('submit', submitAuthForm);
  content.querySelector('#authModeToggle').addEventListener('click', () => {
    authMode = authMode === 'signin' ? 'signup' : 'signin';
    renderAuthDialog();
  });
  if (!dialog.open) dialog.showModal();
}

function openAuthDialog(message = '') {
  if (!supabaseEnabled) {
    const content = dialog.querySelector('#movieDialogContent');
    content.innerHTML = `<article class="detail-sheet auth-sheet"><div class="detail-body">
      <div class="eyebrow">ACCOUNT SETUP</div>
      <h2 id="dialogTitle">Connect Supabase</h2>
      <p class="detail-overview">${escapeHtml(message || authInitializationError || 'Add your Supabase project URL and publishable/anon key to .env, then run supabase/schema.sql in the Supabase SQL Editor.')}</p>
    </div></article>`;
    if (!dialog.open) dialog.showModal();
    return;
  }
  authMode = 'signin';
  renderAuthDialog(message);
}

function updateAuthButton() {
  const button = document.querySelector('#authButton');
  if (!button) return;
  button.textContent = authUser ? 'Account' : supabaseEnabled ? 'Sign in' : 'Set up login';
  button.setAttribute('aria-label', authUser ? `Account for ${authUser.email}` : supabaseEnabled ? 'Sign in' : 'Set up login');
}

function addAuthButton() {
  const actions = document.querySelector('.actions');
  if (!actions || document.querySelector('#authButton')) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'authButton';
  button.className = 'join auth-button';
  button.textContent = 'Sign in';
  button.addEventListener('click', () => {
    if (authUser) openAccountDialog();
    else openAuthDialog();
  });
  actions.append(button);
}

function openAccountDialog() {
  const content = dialog.querySelector('#movieDialogContent');
  content.innerHTML = `<article class="detail-sheet auth-sheet"><div class="detail-body">
    <div class="eyebrow">SIGNED IN</div>
    <h2 id="dialogTitle">Your account</h2>
    <p class="detail-overview">${escapeHtml(authUser?.email || '')}</p>
    <button class="primary" id="signOutButton" type="button">Sign out</button>
    <p class="auth-status" id="authStatus" role="status"></p>
  </div></article>`;
  content.querySelector('#signOutButton').addEventListener('click', async event => {
    event.currentTarget.disabled = true;
    try {
      const { error } = await supabaseClient.auth.signOut();
      if (error) throw error;
      dialog.close();
    } catch (error) {
      console.error(error);
      renderAuthStatus(error.message || 'Could not sign out. Please try again.', true);
      event.currentTarget.disabled = false;
    }
  });
  if (!dialog.open) dialog.showModal();
}

async function submitAuthForm(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('[type="submit"]');
  const email = form.elements.email.value.trim();
  const password = form.elements.password.value;
  submit.disabled = true;
  renderAuthStatus('Please wait…');
  try {
    if (!supabaseClient) throw new Error(authInitializationError || 'Login is not configured yet.');
    if (authMode === 'signup') {
      const { data, error } = await supabaseClient.auth.signUp({
        email,
        password,
        options: { emailRedirectTo: window.location.origin }
      });
      if (error) throw error;
      if (!data.session) {
        renderAuthStatus('Account created. Check your email to confirm it, then sign in.');
        submit.disabled = false;
        return;
      }
    } else {
      const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }
    dialog.close();
  } catch (error) {
    console.error(error);
    renderAuthStatus(error.message || 'Could not sign in. Please try again.', true);
    submit.disabled = false;
  }
}

async function signInWithGoogle(event) {
  const button = event.currentTarget;
  button.disabled = true;
  renderAuthStatus('Connecting to Google…');
  try {
    if (!supabaseClient) throw new Error(authInitializationError || 'Login is not configured yet.');
    const { error } = await supabaseClient.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin }
    });
    if (error) throw error;
  } catch (error) {
    console.error(error);
    renderAuthStatus(error.message || 'Google sign-in failed. Please try again.', true);
    button.disabled = false;
  }
}

async function loadSupabaseSdk() {
  if (window.supabase?.createClient) return;
  await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js';
    script.onload = resolve;
    script.onerror = () => reject(new Error('Could not load the Supabase client library.'));
    document.head.append(script);
  });
  if (!window.supabase?.createClient) throw new Error('Supabase client library did not initialize.');
}

async function initializeAuth() {
  try {
    const response = await fetch('/api/config');
    if (!response.ok) throw new Error(`Account configuration request failed (${response.status})`);
    const config = await response.json();
    if (!config.supabase?.url || !config.supabase?.anonKey) {
      authInitializationError = 'Add SUPABASE_URL and SUPABASE_ANON_KEY to .env, then run supabase/schema.sql in your Supabase SQL Editor.';
      addAuthButton();
      updateAuthButton();
      return;
    }
    supabaseEnabled = true;
    addAuthButton();
    await loadSupabaseSdk();
    supabaseClient = window.supabase.createClient(config.supabase.url, config.supabase.anonKey);
    supabaseClient.auth.onAuthStateChange((_event, session) => {
      const nextUser = session?.user || null;
      if (authUser?.id !== nextUser?.id) userWatchlist = [];
      authUser = nextUser;
      updateAuthButton();
      updateWatchlistCount();
      if (authUser) {
        setTimeout(() => loadUserWatchlist().catch(error => {
          console.error(error);
          if (dialog.open) renderAuthStatus(`Could not load your saved titles: ${error.message}`, true);
        }), 0);
      }
    });
    const { data, error } = await supabaseClient.auth.getSession();
    if (error) throw error;
    authUser = data.session?.user || null;
    updateAuthButton();
    if (authUser) await loadUserWatchlist();
    else updateWatchlistCount();
  } catch (error) {
    const setup = 'Set SUPABASE_URL and SUPABASE_ANON_KEY in .env and run supabase/schema.sql in the Supabase SQL Editor.';
    authInitializationError = `${error.message || 'Login could not be initialized.'} ${setup}`;
    console.error(error);
    addAuthButton();
    updateAuthButton();
  }
}

async function openWatchlist() {
  await authInitialization;
  if (supabaseEnabled && !authUser) {
    openAuthDialog('Sign in to view your saved titles.');
    return;
  }
  if (supabaseEnabled) {
    try {
      await loadUserWatchlist();
    } catch (error) {
      console.error(error);
      const content = dialog.querySelector('#movieDialogContent');
      content.innerHTML = `<article class="detail-sheet"><div class="detail-body">
        <div class="eyebrow">YOUR PERSONAL SHORTLIST</div>
        <h2 id="dialogTitle">My picks</h2>
        <p class="detail-overview">Could not load your saved titles: ${escapeHtml(error.message)}</p>
      </div></article>`;
      dialog.showModal();
      return;
    }
  }
  const saved = watchlist();
  const content = dialog.querySelector('#movieDialogContent');
  content.innerHTML = `<article class="detail-sheet"><div class="detail-body">
    <div class="eyebrow">YOUR PERSONAL SHORTLIST</div>
    <h2 id="dialogTitle">My picks</h2>
    ${saved.length
      ? `<div class="saved-grid">${saved.map(item => `<button type="button" data-saved-key="${escapeHtml(item.key)}">${item.posterUrl ? `<img src="${imageUrl(item.posterUrl)}" alt="">` : ''}<b>${escapeHtml(item.title)}</b><small>${escapeHtml(item.releaseDate?.slice(0, 4) || 'Saved title')}</small></button>`).join('')}</div>`
      : '<p class="detail-overview">No titles saved yet. Open a film and choose “Save for later.”</p>'}
  </div></article>`;
  dialog.showModal();
  content.querySelectorAll('[data-saved-key]').forEach(button => {
    button.addEventListener('click', () => {
      const item = catalogue.find(candidate => itemKey(candidate) === button.dataset.savedKey);
      if (item) openTitle(item);
    });
  });
}

function dialogMarkup(item, community = null) {
  const heroImage = item.backdropUrl || item.posterUrl;
  const cast = item.cast?.length
    ? `<p><b>Featuring</b> ${item.cast.map(escapeHtml).join(' · ')}</p>`
    : '';
  const director = item.director ? `<p><b>Director</b> ${escapeHtml(item.director)}</p>` : '';
  const runtime = item.runtime ? `<p><b>Runtime</b> ${escapeHtml(item.runtime)} min</p>` : '';
  const platforms = item.streamingPlatforms?.length
    ? `<p><b>Watch in India</b> ${item.streamingPlatforms.map(escapeHtml).join(' · ')}</p>`
    : '<p><b>Where to watch</b> Streaming availability is not listed by TMDB for India.</p>';
  const votes = community || { watch: 0, skip: 0, total: 0, viewerVote: null };
  const percentage = votes.total ? Math.round((votes.watch / votes.total) * 100) : 0;
  const communityResult = votes.total
    ? `<div class="verdict-meter"><span style="width:${percentage}%"></span></div><p class="verdict-count"><b>${percentage}%</b> would watch · ${votes.total.toLocaleString()} community ${votes.total === 1 ? 'vote' : 'votes'}</p>`
    : '<p class="verdict-count">Be the first to weigh in. Community votes are separate from TMDB ratings.</p>';
  const viewerVote = votes.viewerVote
    ? '<p class="vote-confirmation">Your vote is included. You can change it anytime.</p>'
    : '';
  const voteNote = supabaseEnabled
    ? authUser ? 'Your vote is private to your account and can be changed anytime.' : 'Sign in to add a personal vote.'
    : 'One quick vote per browser profile. Votes are anonymous and are not professional reviews.';
  const overview = item.overview
    ? `<p class="detail-overview">${escapeHtml(item.overview)}</p>`
    : `<p class="detail-overview">${escapeHtml(item.description || 'Synopsis is not available yet. Check back as this title is updated.')}</p>`;
  const backdrop = heroImage
    ? `<div class="detail-backdrop" style="background-image:linear-gradient(0deg,#18191b 0%,rgba(24,25,27,.15) 100%),url('${imageUrl(heroImage)}')"></div>`
    : '<div class="detail-backdrop detail-backdrop-empty"></div>';
  const saved = isSaved(item);
  const similar = item.recommendations?.length
    ? `<section class="similar-titles"><span class="eyebrow">IF THIS FITS YOUR MOOD</span><div>${item.recommendations.slice(0, 4).map(recommended =>
        `<button type="button" data-search-title="${escapeHtml(recommended.title)}"><b>${escapeHtml(recommended.title)}</b><small>${escapeHtml(recommended.releaseDate?.slice(0, 4) || '')}</small></button>`
      ).join('')}</div></section>`
    : '';
  return `<article class="detail-sheet">
    ${backdrop}
    <div class="detail-body">
      <div class="eyebrow">${escapeHtml(plainMetadata(item) || 'TITLE')}</div>
      <h2 id="dialogTitle">${escapeHtml(item.title)}</h2>
      <div class="detail-heading-row"><div class="detail-ratings">${tmdbRating(item)}</div><button type="button" class="watchlist-button ${saved ? 'saved' : ''}" data-watchlist="${saved ? 'saved' : 'save'}">${saved ? 'Saved to tonight' : '+ Save for later'} <span>☆</span></button></div>
      <p class="auth-status save-status" id="saveStatus" role="status"></p>
      ${overview}
      <div class="audience-grid">
        <section><span class="eyebrow">A GOOD FIT IF</span><p>${escapeHtml(audienceFit(item))}</p></section>
        <section><span class="eyebrow">MAY NOT BE FOR YOU IF</span><p>${escapeHtml(audienceCaveat(item))}</p></section>
      </div>
      <div class="detail-facts">${director}${cast}${runtime}${platforms}</div>
      ${similar}
      <section class="community-vote">
        <div><span class="eyebrow">THE COMMUNITY VERDICT</span><h3>Would you watch it?</h3></div>
        <div class="vote-actions">
          <button type="button" class="vote-button ${votes.viewerVote === 'watch' ? 'selected' : ''}" data-vote="watch" ${votes.viewerVote === 'watch' ? 'aria-pressed="true"' : 'aria-pressed="false"'}>I'd watch <span>↗</span></button>
          <button type="button" class="vote-button ${votes.viewerVote === 'skip' ? 'selected' : ''}" data-vote="skip" ${votes.viewerVote === 'skip' ? 'aria-pressed="true"' : 'aria-pressed="false"'}>Not for me <span>×</span></button>
        </div>
        <div class="community-result" aria-live="polite">${communityResult}${viewerVote}</div>
        <small>${escapeHtml(voteNote)}</small>
      </section>
      <div class="detail-attribution">Film metadata and artwork are provided by TMDB. ${item.researchSources?.length ? `Editorial research: ${item.researchSources.map((source, i) => `<a href="${imageUrl(source)}" target="_blank" rel="noopener noreferrer">Source ${i + 1}</a>`).join(' · ')}.` : ''}</div>
    </div>
  </article>`;
}

function normalizeVoteSummary(summary) {
  return {
    watch: Number(summary?.watch || 0),
    skip: Number(summary?.skip || 0),
    total: Number(summary?.total || 0),
    viewerVote: summary?.viewer_vote || summary?.viewerVote || null
  };
}

async function loadCommunityVoteSummary(item) {
  if (supabaseEnabled) {
    if (!supabaseClient) throw new Error(authInitializationError || 'Community voting is not configured.');
    const { data, error } = await supabaseClient.rpc('get_community_vote_summary', {
      p_media_type: item.mediaType || 'movie',
      p_media_id: item.id
    });
    if (error) throw error;
    const summary = Array.isArray(data) ? data[0] : data;
    return { [itemKey(item)]: normalizeVoteSummary(summary) };
  }
  const response = await fetch(`/api/community?items=${encodeURIComponent(itemKey(item))}`);
  if (!response.ok) throw new Error(`Community data request failed (${response.status})`);
  return response.json();
}

async function openTitle(item) {
  await authInitialization;
  currentItem = item;
  const content = dialog.querySelector('#movieDialogContent');
  content.innerHTML = dialogMarkup(item);
  dialog.showModal();
  try {
    const summaries = await loadCommunityVoteSummary(item);
    if (dialog.open && currentItem === item) {
      content.innerHTML = dialogMarkup(item, summaries[itemKey(item)]);
      attachVoteActions(item);
    }
  } catch (error) {
    console.error(error);
    const result = content.querySelector('.community-result');
    if (result) result.innerHTML = `<p class="vote-confirmation">Community votes are temporarily unavailable: ${escapeHtml(error.message)}</p>`;
    attachVoteActions(item);
  }
  if (!content.querySelector('[data-vote]')) attachVoteActions(item);
}

function attachVoteActions(item) {
  const content = dialog.querySelector('#movieDialogContent');
  content.querySelectorAll('[data-watchlist]').forEach(button => {
    button.addEventListener('click', async () => {
      button.disabled = true;
      const status = content.querySelector('#saveStatus');
      try {
        const saved = await toggleWatchlist(item);
        if (saved === null) {
          button.disabled = false;
          return;
        }
        if (status) status.textContent = '';
        button.disabled = false;
        button.classList.toggle('saved', saved);
        button.dataset.watchlist = saved ? 'saved' : 'save';
        button.innerHTML = saved ? 'Saved to tonight <span>★</span>' : '+ Save for later <span>☆</span>';
      } catch (error) {
        console.error(error);
        if (status) status.textContent = `Could not update My Picks: ${error.message}`;
        button.disabled = false;
      }
    });
  });
  content.querySelectorAll('[data-search-title]').forEach(button => {
    button.addEventListener('click', async () => {
      await searchMovies(button.dataset.searchTitle, true);
      const match = searchCatalogue.find(candidate => candidate.title.toLowerCase() === button.dataset.searchTitle.toLowerCase());
      if (match) openTitle(match);
    });
  });
  content.querySelectorAll('[data-vote]').forEach(button => {
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        if (supabaseEnabled && !authUser) {
          openAuthDialog('Sign in to add or change your personal vote.');
          return;
        }
        let data;
        if (supabaseEnabled) {
          if (!supabaseClient) throw new Error(authInitializationError || 'Community voting is not configured.');
          const { data: summary, error } = await supabaseClient.rpc('cast_community_vote', {
            p_media_type: item.mediaType || 'movie',
            p_media_id: item.id,
            p_verdict: button.dataset.vote
          });
          if (error) throw error;
          data = { [itemKey(item)]: normalizeVoteSummary(Array.isArray(summary) ? summary[0] : summary) };
        } else {
          const response = await fetch('/api/community', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              mediaType: item.mediaType,
              id: item.id,
              verdict: button.dataset.vote
            })
          });
          if (!response.ok) throw new Error(`Vote could not be saved (${response.status})`);
          data = await response.json();
        }
        content.innerHTML = dialogMarkup(item, data[itemKey(item)]);
        attachVoteActions(item);
      } catch (error) {
        console.error(error);
        const result = content.querySelector('.community-result');
        if (result) result.innerHTML = `<p class="vote-confirmation">Your vote could not be saved: ${escapeHtml(error.message)}</p>`;
        button.disabled = false;
      }
    });
  });
}

async function loadAnalytics() {
  const total = document.querySelector('#totalVisits');
  const unique = document.querySelector('#uniqueVisitors');
  if (!total || !unique) return;
  try {
    const response = await fetch('/api/analytics');
    if (!response.ok) throw new Error(`Analytics request failed (${response.status})`);
    const data = await response.json();
    total.textContent = Number(data.totalVisits).toLocaleString();
    unique.textContent = Number(data.uniqueVisitors).toLocaleString();
  } catch (error) {
    console.error(error);
    total.textContent = analyticsFallback.totalVisits.toLocaleString();
    unique.textContent = analyticsFallback.uniqueVisitors.toLocaleString();
  }
}

async function loadContent() {
  try {
    const response = await fetch('/api/content');
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || `Content request failed (${response.status})`);
    }
    const data = await response.json();
    const latest = Array.isArray(data.latest) ? data.latest : [];
    const trending = Array.isArray(data.trending) ? data.trending : [];
    const collections = Array.isArray(data.collections) ? data.collections : [];
    const regional = Array.isArray(data.regional) ? data.regional : [];
    const worldwide = Array.isArray(data.worldwide) ? data.worldwide : [];
    const ott = Array.isArray(data.ott) ? data.ott : [];
    const ottEnglish = Array.isArray(data.ottEnglish) ? data.ottEnglish : ott.filter(item => String(item.language).toUpperCase() === 'EN');
    const ottHindi = Array.isArray(data.hindiOttPopular)
      ? data.hindiOttPopular
      : Array.isArray(data.ottHindi) ? data.ottHindi : ott.filter(item => String(item.language).toUpperCase() === 'HI');
    const hindiOttToday = Array.isArray(data.hindiOttToday) ? data.hindiOttToday : [];
    const hindiOttRecent = Array.isArray(data.hindiOttRecent) ? data.hindiOttRecent : [];
    const hindiOttCombined = [...new Map(
      [...ottHindi, ...hindiOttToday, ...hindiOttRecent].map(item => [itemKey(item), item])
    ).values()];
    const ottAnime = Array.isArray(data.ottAnime) ? data.ottAnime : ott.filter(item =>
      String(item.language).toUpperCase() === 'JA'
      || (item.genres || []).some(genre => /animation/i.test(genre)));
    const upcoming = Array.isArray(data.upcoming) ? data.upcoming : [];
    const allTitles = [...latest, ...trending, ...regional, ...worldwide, ...ott, ...upcoming, ...hindiOttToday, ...hindiOttRecent, ottHindi, ...collections.flatMap(collection => collection.items || [])].flat();
    catalogue = [...new Map([...allTitles, ...searchCatalogue].map(item => [itemKey(item), item])).values()];
    collectionMembership = new Map(collections.map(collection => [
      collection.id,
      new Set((collection.items || []).map(itemKey))
    ]));
    collectionMembership.set('all', new Set(catalogue.map(itemKey)));
    collectionMembership.set('tonight', new Set([...latest, ...trending, ...ott].map(itemKey)));
    renderCatalogue();
    const spotlightItems = [...ott, ...latest];
    renderSpotlight(spotlightItems);
    renderCollectionTiles(collections);
    renderCollectionPage(collections);
    const renderGrid = (selector, items, emptyMessage) => {
      const element = document.querySelector(selector);
      if (element) element.innerHTML = items.length
        ? items.slice(0, 8).map(card).join('')
        : `<p class="loading-note">${emptyMessage}</p>`;
    };
    renderGrid('#regionalGrid', regional, 'No regional releases are available right now.');
    renderGrid('#worldwideGrid', worldwide, 'No worldwide releases are available right now.');
    renderGrid('#ottGrid', ott, 'No confirmed OTT releases are available right now.');
    const ottGrid = document.querySelector('#ottPopularGrid');
    let selectedOtt = ott;
    const renderOttGrid = (items, limit = 12) => {
      if (!ottGrid) return;
      ottGrid.innerHTML = items.length
        ? items.slice(0, limit).map(card).join('')
        : '<p class="loading-note">No titles are available in this category right now.</p>';
    };
    if (ottGrid) {
      renderOttGrid(ott);
      document.querySelectorAll('[data-ott-filter]').forEach(button => {
        button.addEventListener('click', () => {
          document.querySelectorAll('[data-ott-filter]').forEach(filter => {
            filter.classList.toggle('active', filter === button);
            filter.setAttribute('aria-pressed', String(filter === button));
          });
          selectedOtt = button.dataset.ottFilter === 'english'
            ? ottEnglish
            : button.dataset.ottFilter === 'hindi'
              ? hindiOttCombined
              : button.dataset.ottFilter === 'anime'
                ? ottAnime
                : ott;
          renderOttGrid(selectedOtt, button.dataset.ottFilter === 'hindi' ? 24 : 12);
        });
      });
    }
    const upcomingElement = document.querySelector('#upcomingGrid');
    const bigUpcoming = collections.find(collection => collection.id === 'big-upcoming');
    if (upcomingElement) {
      upcomingElement.innerHTML = bigUpcoming?.items?.length
        ? bigUpcoming.items.slice(0, 4).map(card).join('')
        : '<p class="loading-note">Upcoming releases are temporarily unavailable.</p>';
    }
    const trendElement = document.querySelector('#trendGrid');
    if (trendElement) {
      const onTrendingPage = document.body.querySelector('.page-trending');
      const trendItems = onTrendingPage ? [...ott, ...trending] : trending;
      trendElement.innerHTML = trendItems.length
        ? trendItems.slice(0, onTrendingPage ? 12 : 5).map(onTrendingPage ? card : trendCard).join('')
        : '<p class="loading-note">No streaming titles are available right now.</p>';
    }
    const latestElement = document.querySelector('#latestGrid');
    if (latestElement && document.body.querySelector('.page') && !document.body.querySelector('#collectionsGrid')) {
      const onLatestPage = document.querySelector('.page') && document.title.includes('New & Upcoming');
      if (onLatestPage) {
        const latestPageItems = [...upcoming, ...regional, ...worldwide, ...latest];
        latestElement.innerHTML = latestPageItems.length
          ? latestPageItems.slice(0, 24).map(card).join('')
          : '<p class="loading-note">No upcoming or recently released titles are available right now.</p>';
      }
    }
  } catch (error) {
    console.error(error);
    for (const selector of ['#latestGrid', '#trendGrid']) {
      const element = document.querySelector(selector);
      if (element) {
        element.innerHTML = '<p class="loading-note"></p>';
        element.querySelector('.loading-note').textContent = error.message || 'Fresh catalogue data is temporarily unavailable.';
      }
    }
    const spotlight = document.querySelector('#spotlight');
    if (spotlight) {
      spotlight.innerHTML = '<div class="spotlight-offline"></div>';
      spotlight.querySelector('.spotlight-offline').textContent = error.message || 'Fresh picks are temporarily unavailable. Please try again shortly.';
    }
    for (const selector of ['#featuredCollections', '#collectionsGrid']) {
      const element = document.querySelector(selector);
      if (element) {
        element.innerHTML = '<p class="loading-note"></p>';
        element.querySelector('.loading-note').textContent = error.message || 'Hindi film collections are temporarily unavailable.';
      }
    }
  }
}

initDialog();
authInitialization = initializeAuth();
document.addEventListener('error', event => {
  const image = event.target;
  if (image instanceof HTMLImageElement && image.hasAttribute('data-title-image')) {
    image.replaceWith(Object.assign(document.createElement('div'), {
      className: 'poster-placeholder',
      role: 'img',
      ariaLabel: 'Artwork unavailable'
    }));
  }
}, true);
loadAnalytics();
loadContent();
updateWatchlistCount();
document.querySelector('#watchlistButton')?.addEventListener('click', openWatchlist);

document.querySelector('#catalogFilters')?.addEventListener('click', event => {
  const button = event.target.closest('[data-filter]');
  if (!button) return;
  currentFilter = button.dataset.filter;
  document.querySelectorAll('#catalogFilters [data-filter]').forEach(filter => {
    filter.classList.toggle('active', filter === button);
    filter.setAttribute('aria-pressed', String(filter === button));
  });
  renderCatalogue();
});

const movieSearch = document.querySelector('#movieSearch');
movieSearch?.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => searchMovies(movieSearch.value), 350);
});
document.querySelector('#movieSearchForm')?.addEventListener('submit', event => {
  event.preventDefault();
  clearTimeout(searchTimer);
  searchMovies(movieSearch?.value || '', true);
});
document.addEventListener('click', event => {
  if (!event.target.closest('.search-wrap')) {
    document.querySelector('#searchResults')?.setAttribute('hidden', '');
  }
});
