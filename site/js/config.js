// Site configuration. URLs are resolved from this file, so they work from every page
// (/, /tv/, /make/) and under any base path.
const at = (path) => new URL(path, import.meta.url).href;

export const CONFIG = {
  dataUrl: at('../data/shows.json'),
  moviesUrl: at('../data/movies.json'),
  tvIndexUrl: at('../data/tv/index.json'),
  tvShardUrl: (k) => at('../data/tv/s/' + k + '.json'),
  // Anonymous play results go here. An empty string switches reporting off for everyone.
  playsUrl: at('../api/play'),
  roomUrl: at('../api/room'),
  roomResultUrl: at('../api/room-result'),
  moviesPage: at('../'),
  tvPage: at('../tv/'),
  makePage: at('../make/'),
};
