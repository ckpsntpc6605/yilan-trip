// Supabase 設定：在 Supabase 後台 Project Settings → API 可以找到這兩個值。
// anon（publishable）key 本來就是設計給網頁公開使用的，資料權限由資料表的 RLS 規則控管。
window.TRIP_CONFIG = Object.freeze({
  supabaseUrl: '',
  supabaseKey: '',
});
