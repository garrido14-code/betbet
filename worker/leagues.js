/**
 * The competitions the app lists, by slug only.
 *
 * The Worker cannot import `src/lib/leagues.ts` (it ships its own files, not the
 * bundle), so this is that table's slugs, kept identical by a test. The
 * scheduler uses it to warm the feed before anyone opens the app.
 *
 * `por.2` and `por.taca.liga` are intentionally absent: ESPN does not publish
 * them, and the second provider answers them on its own endpoint. Keeping them
 * out of FEED_LEAGUES stops the ESPN warm from spending fetches on boards that
 * do not exist.
 */
export const FEED_LEAGUES = [
  'ger.1', 'uefa.champions', 'uefa.europa.conf', 'ned.1', 'uefa.europa', 'esp.1', 'gre.1', 'por.1',
  'fra.1', 'uefa.nations', 'eng.1', 'bel.1', 'uefa.euroq', 'fifa.worldq.uefa', 'ita.1', 'tur.1',
  'afc.asian.cup', 'afc.cupq', 'caf.nations', 'caf.nations_qual', 'caf.championship', 'global.gulf_cup', 'arg.copa_de_la_superliga', 'arg.1',
  'arg.supercopa', 'arg.supercopa.internacional', 'arg.trofeo_de_la_campeones', 'aff.championship', 'bra.1', 'bra.supercopa_do_brazil', 'concacaf.confederations_playoff', 'concacaf.gold',
  'concacaf.gold_qual', 'concacaf.nations.league', 'concacaf.u23', 'conmebol.libertadores', 'fifa.conmebol.olympicsq', 'conmebol.recopa', 'conmebol.sudamericana', 'global.club_challenge',
  'global.finalissima', 'global.u20.intercontinental_cup', 'conmebol.america', 'arg.copa', 'bra.copa_do_brazil', 'ita.coppa_italia', 'caf.cosafa', 'fra.coupe_de_france',
  'ned.supercup', 'ned.cup', 'eng.league_cup', 'eng.trophy', 'eng.charity', 'eng.fa', 'fifa.cwc', 'fifa.intercontinental_cup',
  'fifa.world.u17', 'fifa.world.u20', 'fifa.world', 'fifa.worldq.afc', 'fifa.worldq.caf', 'fifa.worldq.concacaf', 'fifa.worldq.conmebol', 'fifa.worldq.ofc',
  'fifa.wcq.ply', 'fra.super_cup', 'ger.dfb_pokal', 'ger.super_cup', 'fifa.friendly', 'ita.super_cup', 'fifa.concacaf.olympicsq',
  'fifa.olympics', 'afc.saff.championship', 'ksa.kings.cup', 'ksa.1', 'esp.copa_del_rey', 'esp.super_cup', 'por.taca.portugal', 'uefa.champions_qual',
  'uefa.europa.conf_qual', 'uefa.europa_qual', 'uefa.euro', 'uefa.euro.u19', 'uefa.euro_u21', 'uefa.euro_u21_qual', 'uefa.super_cup', 'fifa.friendly_u21', 'conmebol.america_qual',
];

/**
 * What a leg's league code means: the abbreviation the app shows, and the ESPN
 * slug the referee needs to read that day's scoreboard. Copied from
 * `src/lib/leagues.ts` — every competition the app lists — and kept identical
 * by a test, so a leg from any of them is decided instead of dropped.
 */
export const LEAGUE_SLUGS = {
  ALE: 'ger.1', UCL: 'uefa.champions', UECL: 'uefa.europa.conf', HOL: 'ned.1',
  UEL: 'uefa.europa', ESP: 'esp.1', GRE: 'gre.1', POR: 'por.1',
  FRA: 'fra.1', UNL: 'uefa.nations', ING: 'eng.1', BEL: 'bel.1',
  EUQ: 'uefa.euroq', WCQ: 'fifa.worldq.uefa', ITA: 'ita.1', TUR: 'tur.1',
  AFA: 'afc.asian.cup', AAQ: 'afc.cupq', AFN: 'caf.nations', ANQ: 'caf.nations_qual',
  ANC: 'caf.championship', AR3: 'global.gulf_cup', ACS: 'arg.copa_de_la_superliga', ALP: 'arg.1',
  ARG: 'arg.supercopa', ARI: 'arg.supercopa.internacional', AR2: 'arg.trofeo_de_la_campeones', ASC: 'aff.championship',
  BRS: 'bra.1', BRR: 'bra.supercopa_do_brazil', CON: 'concacaf.confederations_playoff', COG: 'concacaf.gold',
  CGQ: 'concacaf.gold_qual', CNL: 'concacaf.nations.league', CUT: 'concacaf.u23', COL: 'conmebol.libertadores',
  CPO: 'fifa.conmebol.olympicsq', COR: 'conmebol.recopa', COS: 'conmebol.sudamericana', CU2: 'global.club_challenge',
  CUC: 'global.finalissima', CUU: 'global.u20.intercontinental_cup', COA: 'conmebol.america', CAQ: 'conmebol.america_qual', CO2: 'arg.copa',
  COB: 'bra.copa_do_brazil', COI: 'ita.coppa_italia', CO8: 'caf.cosafa', FR2: 'fra.coupe_de_france',
  DJC: 'ned.supercup', DKB: 'ned.cup', ENC: 'eng.league_cup', ENE: 'eng.trophy',
  EFC: 'eng.charity', ENF: 'eng.fa', FCW: 'fifa.cwc', FII: 'fifa.intercontinental_cup',
  FU1: 'fifa.world.u17', FU2: 'fifa.world.u20', FIW: 'fifa.world', FW5: 'fifa.worldq.afc',
  FW6: 'fifa.worldq.caf', FW4: 'fifa.worldq.concacaf', FW7: 'fifa.worldq.conmebol', FW8: 'fifa.worldq.ofc',
  FWQ: 'fifa.wcq.ply', FTD: 'fra.super_cup', GER: 'ger.dfb_pokal', GES: 'ger.super_cup',
  INF: 'fifa.friendly', ITS: 'ita.super_cup', MS2: 'fifa.concacaf.olympicsq',
  MSO: 'fifa.olympics', SAC: 'afc.saff.championship', SKS: 'ksa.kings.cup', SPL: 'ksa.1',
  SCD: 'esp.copa_del_rey', SPA: 'esp.super_cup', TAP: 'por.taca.portugal', UC2: 'uefa.champions_qual',
  UC3: 'uefa.europa.conf_qual', UE2: 'uefa.europa_qual', UEC: 'uefa.euro', UE4: 'uefa.euro.u19',
  UEU: 'uefa.euro_u21', UE3: 'uefa.euro_u21_qual', UEF: 'uefa.super_cup', U2I: 'fifa.friendly_u21',
};

/**
 * Competitions the app offers but the ESPN referee cannot decide: their legs
 * are left to the app's own feed and are never indexed for the server sweep.
 * Indexing one would ask ESPN for a board that does not exist and, at best,
 * expire a ticket the app could still settle correctly.
 */
export const EXTERNAL_SLUGS = new Set([
  'por.2',
  'por.taca.liga',
  'tur.turkiye_cup',
  'bel.cup',
  'gre.cup',
  'ksa.super_cup',
]);
