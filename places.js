// Google Places（新版）地址搜尋：下拉建議、選取後取得座標、用文字直接找座標。
// 需要在 config.js 填 googleMapsKey；沒填時 window.TripPlaces.enabled 為 false，網站其他功能照常。
(() => {
  const KEY = (window.TRIP_CONFIG?.googleMapsKey ?? '').trim();
  const FIELDS = Object.freeze(['displayName', 'formattedAddress', 'location']);
  // 以宜蘭為中心、半徑 50 公里優先，但不限制只能找宜蘭
  const BIAS = Object.freeze({ center: { lat: 24.68, lng: 121.79 }, radius: 50000 });

  const loadScript = () => new Promise((resolve, reject) => {
    if (window.google?.maps?.importLibrary) { resolve(); return; }
    const cb = `__tripMapsReady${Date.now()}`;
    window[cb] = () => { delete window[cb]; resolve(); };
    const params = new URLSearchParams({
      key: KEY, v: 'weekly', language: 'zh-TW', region: 'TW', loading: 'async', callback: cb,
    });
    const script = Object.assign(document.createElement('script'), {
      src: `https://maps.googleapis.com/maps/api/js?${params}`, async: true, onerror: () => reject(new Error('load failed')),
    });
    document.head.append(script);
  });

  const lib = (() => {
    const cache = { promise: null };
    return () => {
      cache.promise = cache.promise ?? loadScript().then(() => google.maps.importLibrary('places'))
        .catch((err) => { cache.promise = null; throw err; });
      return cache.promise;
    };
  })();

  const session = { token: null };

  const toResult = (place) => ({
    name: place.displayName ?? '',
    address: place.formattedAddress ?? '',
    lat: Number(place.location.lat().toFixed(6)),
    lng: Number(place.location.lng().toFixed(6)),
  });

  // 回傳 [{ text, main, secondary, prediction }]
  const suggest = async (input) => {
    const { AutocompleteSuggestion, AutocompleteSessionToken } = await lib();
    session.token = session.token ?? new AutocompleteSessionToken();
    const { suggestions } = await AutocompleteSuggestion.fetchAutocompleteSuggestions({
      input, sessionToken: session.token, language: 'zh-TW', region: 'tw', locationBias: BIAS,
    });
    return suggestions
      .map((s) => s.placePrediction)
      .filter(Boolean)
      .map((p) => ({
        text: p.text?.text ?? '', main: p.mainText?.text ?? p.text?.text ?? '', secondary: p.secondaryText?.text ?? '', prediction: p,
      }));
  };

  const resolve = async ({ prediction }) => {
    const place = prediction.toPlace();
    await place.fetchFields({ fields: [...FIELDS] });
    session.token = null; // 一次選取結束一個計費 session
    return toResult(place);
  };

  const searchText = async (textQuery) => {
    const { Place } = await lib();
    const { places } = await Place.searchByText({
      textQuery, fields: [...FIELDS], maxResultCount: 1, language: 'zh-TW', region: 'tw', locationBias: BIAS,
    });
    return places?.[0]?.location ? toResult(places[0]) : null;
  };

  window.TripPlaces = Object.freeze({ enabled: Boolean(KEY), suggest, resolve, searchText });
})();
