// Fake API responses shaped like GET /v1/observations/updates and /v1/observations.
const ME = 1001;
const users = {
  letiziaw: { id: 2, login: "letiziaw" },
  jihanmakayla: { id: 3, login: "jihanmakayla" },
  nbareschu: { id: 4, login: "nbareschu" },
  fertam: { id: 5, login: "fertam" },
  armen_e: { id: ME, login: "armen_e" },
  mycofan: { id: 6, login: "mycofan" }
};
for (const u of Object.values(users)) u.icon_url = `https://example.invalid/avatars/${u.login}.svg`;
const taxa = {
  crepidotus: { id: 63, name: "Crepidotus", rank: "genus", rank_level: 20, preferred_common_name: "Oysterlings" },
  xylaria: { id: 64, name: "Xylaria hypoxylon", rank: "species", rank_level: 10, preferred_common_name: "Candlesnuff Fungus" },
  lepanthes: { id: 65, name: "Lepanthes", rank: "genus", rank_level: 20 },
  anthurium: { id: 66, name: "Anthurium", rank: "genus", rank_level: 20 },
  araceae: { id: 67, name: "Araceae", rank: "family", rank_level: 30, preferred_common_name: "Arum Family" }
};
const photo = n => [{ url: `https://example.invalid/photos/${n}/square.jpg` }];
const observations = [
  { id: 501, user: users.armen_e, taxon: taxa.xylaria, place_guess: "Sintra, Portugal", observed_on: "2026-11-28", photos: photo(501) },
  { id: 502, user: users.armen_e, taxon: taxa.crepidotus, place_guess: "Sintra, Portugal", observed_on: "2026-11-29", photos: photo(502) },
  { id: 601, user: users.nbareschu, taxon: taxa.anthurium, place_guess: "Mindo, Ecuador", observed_on: "2026-11-30", photos: photo(601) },
  { id: 602, user: users.fertam, taxon: taxa.araceae, place_guess: "Antioquia, Colombia", observed_on: "2026-12-01", photos: [] },
  { id: 603, user: users.paya_anamaria || { id: 7, login: "paya_anamaria" }, taxon: taxa.lepanthes, place_guess: "Cauca, Colombia", observed_on: "2026-12-02", photos: photo(603) }
];
const now = Date.now(); // relative times, so one item is always from "today"
const ago = h => new Date(now - h * 3600e3).toISOString();
const comment = (id, user, body) => ({ id, uuid: `c-${id}`, body, user });
const ident = (id, user, taxon, extra = {}) => ({ id, uuid: `i-${id}`, user, taxon, body: extra.body || null, category: extra.category || "supporting", current: extra.current !== false });

const owner = [
  { id: 1, resource_type: "Observation", resource_id: 501, notifier_type: "Identification", notifier_id: 11, notification: "activity", created_at: ago(1), resource_owner_id: ME, viewed: false, identification: ident(11, users.mycofan, taxa.xylaria, { category: "supporting" }) },
  { id: 2, resource_type: "Observation", resource_id: 502, notifier_type: "Comment", notifier_id: 12, notification: "activity", created_at: ago(30), resource_owner_id: ME, viewed: true, comment: comment(12, users.mycofan, "Nice find! Gills look right for <b>Crepidotus</b>; spore print would confirm. See https://mushroomobserver.org/123") }
];
const following = [
  { id: 3, resource_type: "Observation", resource_id: 601, notifier_type: "Comment", notifier_id: 21, notification: "activity", created_at: ago(20), resource_owner_id: 4, viewed: false, comment: comment(21, users.letiziaw, "@armen_e what do you think about the spadix here?") },
  { id: 4, resource_type: "Observation", resource_id: 601, notifier_type: "Comment", notifier_id: 21, notification: "mention", created_at: ago(20), resource_owner_id: 4, viewed: false, comment: comment(21, users.letiziaw, "@armen_e what do you think about the spadix here?") },
  { id: 5, resource_type: "Observation", resource_id: 603, notifier_type: "Identification", notifier_id: 22, notification: "activity", created_at: ago(25), resource_owner_id: 7, viewed: true, identification: ident(22, users.letiziaw, taxa.lepanthes, { category: "improving" }) },
  { id: 6, resource_type: "Observation", resource_id: 602, notifier_type: "Comment", notifier_id: 23, notification: "activity", created_at: ago(40), resource_owner_id: 5, viewed: true, comment: comment(23, users.jihanmakayla, "Agree with family level for now.") },
  { id: 7, resource_type: "Observation", resource_id: 602, notifier_type: "Identification", notifier_id: 24, notification: "mention", created_at: ago(41), resource_owner_id: 5, viewed: true, identification: ident(24, users.jihanmakayla, taxa.araceae, { body: "cc @armen_e — leaves look like Anthurium to me but not sure", category: "leading" }) }
];
// Full conversations, as returned by /v1/observations.
const byId = Object.fromEntries(observations.map(o => [o.id, o]));
const tp = t => ({ ...t, default_photo: { square_url: `https://example.invalid/taxa/${t.id}/square.jpg` } });
Object.values(taxa).forEach(t => { t.iconic_taxon_name = t.id === 63 || t.id === 64 ? "Fungi" : "Plantae"; });
byId[501].identifications = [
  { ...ident(10, users.armen_e, tp(taxa.xylaria)), created_at: ago(50) },
  { ...owner[0].identification, taxon: tp(taxa.xylaria), created_at: ago(1) }
];
byId[501].comments = [{ ...comment(9, users.armen_e, "Found on a fallen branch."), created_at: ago(49) }];
byId[501].quality_grade = "research";
byId[501].location = "38.79,-9.39";
byId[502].identifications = [{ ...ident(13, users.armen_e, tp(taxa.crepidotus)), created_at: ago(60) }];
byId[502].comments = [{ ...owner[1].comment, created_at: ago(30) }];
byId[602].identifications = [
  { ...ident(25, users.fertam, tp(taxa.araceae)), created_at: ago(70) },
  { ...following[4].identification, taxon: tp(taxa.araceae), created_at: ago(41) }
];
byId[602].comments = [{ ...following[3].comment, created_at: ago(40) }];
byId[601].comments = [{ ...following[0].comment, created_at: ago(20) }];
byId[601].identifications = [{ ...ident(26, users.nbareschu, tp(taxa.anthurium)), created_at: ago(90) }];
byId[603].identifications = [{ ...following[2].identification, taxon: tp(taxa.lepanthes), created_at: ago(25) }];
for (const u of [...owner, ...following]) {
  const n = u.comment || u.identification;
  n.created_at = u.created_at;
  if (n.taxon) n.taxon = tp(n.taxon);
}

module.exports = { owner, following, observations };
