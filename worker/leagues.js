/**
 * The competitions the app lists, by slug only.
 *
 * The Worker cannot import `src/lib/leagues.ts` (it ships its own files, not the
 * bundle), so this is that table's slugs, kept identical by a test. The
 * scheduler uses it to warm the feed before anyone opens the app.
 */
export const FEED_LEAGUES = [
  'ger.1', 'uefa.champions', 'uefa.europa.conf', 'ned.1', 'uefa.europa', 'esp.1',
  'aut.1', 'gre.1', 'por.1', 'fra.1', 'uefa.nations', 'eng.1',
  'bel.1', 'uefa.euroq', 'fifa.worldq.uefa', 'sco.1', 'ita.1', 'tur.1',
  'afc.asian.cup', 'afc.cupq', 'afc.champions', 'afc.champions_qual', 'afc.cup', 'afc.cup_qual',
  'afc.w.asian.cup', 'caf.nations', 'caf.nations_qual', 'caf.championship', 'global.gulf_cup', 'arg.copa_de_la_superliga',
  'arg.1', 'arg.2', 'arg.3', 'arg.supercopa', 'arg.supercopa.internacional', 'arg.trofeo_de_la_campeones',
  'global.arnold.clark_cup', 'aff.championship', 'aus.1', 'aus.w.1', 'bel.promotion.relegation', 'bol.1',
  'bol.ply.rel', 'bra.camp.carioca', 'bra.camp.gaucho', 'bra.camp.mineiro', 'bra.camp.paulista', 'bra.1',
  'bra.2', 'bra.supercopa_do_brazil', 'caf.champions', 'caf.confed', 'campeones.cup', 'chi.1',
  'chi.1.promotion.relegation', 'chi.super_cup', 'chn.1', 'chn.1.promotion.relegation', 'club.friendly', 'col.1',
  'col.superliga', 'concacaf.central.american.cup', 'concacaf.champions', 'concacaf.champions_cup', 'concacaf.confederations_playoff', 'concacaf.gold',
  'concacaf.gold_qual', 'concacaf.nations.league', 'concacaf.u23', 'concacaf.w.champions_cup', 'concacaf.womens.championship', 'concacaf.w.gold',
  'fifa.w.concacaf.olympicsq', 'conmebol.libertadores', 'fifa.conmebol.olympicsq', 'conmebol.recopa', 'conmebol.sudamericana', 'global.club_challenge',
  'global.finalissima', 'global.u20.intercontinental_cup', 'global.w.finalissima', 'conmebol.america', 'conmebol.america.femenina', 'arg.copa',
  'bol.copa', 'chi.copa_chi', 'col.copa', 'bra.copa_do_brazil', 'ita.coppa_italia', 'caf.cosafa',
  'crc.1', 'fra.coupe_de_france', 'den.1', 'ned.playoff.relegation', 'ned.supercup', 'ned.2',
  'ned.cup', 'ned.w.knvb_cup', 'ned.3.promotion.relegation', 'ned.w.1', 'friendly.emirates_cup', 'eng.league_cup',
  'eng.trophy', 'eng.charity', 'eng.fa', 'eng.fa_qual', 'eng.2', 'eng.3',
  'eng.4', 'eng.5', 'eng.w.fa', 'eng.w.1', 'eng.w.promotion.relegation', 'eng.w.league_cup',
  'fifa.cwc', 'fifa.intercontinental_cup', 'fifa.wworld.u17', 'fifa.world.u17', 'fifa.world.u20', 'fifa.w.champions_cup',
  'fifa.wwc', 'fifa.wwcq.ply', 'fifa.wworldq.uefa', 'fifa.world', 'fifa.worldq.afc', 'fifa.worldq.caf',
  'fifa.worldq.concacaf', 'fifa.worldq.conmebol', 'fifa.worldq.ofc', 'fifa.wcq.ply', 'fra.1.promotion.relegation', 'fra.2',
  'fra.w.1', 'fra.super_cup', 'ger.2', 'ger.2.promotion.relegation', 'ger.playoff.relegation', 'ger.dfb_pokal',
  'ger.super_cup', 'gua.1', 'fifa.shebelieves', 'hon.1', 'ind.2', 'ind.1',
  'fifa.intercontinental.cup', 'fifa.friendly', 'ita.2', 'ita.super_cup', 'jpn.1', 'jpn.world_challenge',
  'concacaf.leagues.cup', 'uru.1', 'ecu.1', 'fifa.concacaf.olympicsq', 'fifa.olympics', 'mex.campeon',
  'mex.1', 'mex.w.1', 'mex.2', 'usa.1', 'usa.ncaa.m.1', 'usa.ncaa.w.1',
  'nonfifa', 'can.w.nsl', 'nor.1', 'nor.1.promotion.relegation', 'usa.nwsl', 'usa.nwsl.cup',
  'par.1', 'par.1.supercopa', 'per.1', 'global.pinatar_cup', 'por.1.promotion.relegation', 'rus.1',
  'rus.1.promotion.relegation', 'afc.saff.championship', 'slv.1', 'ksa.kings.cup', 'ksa.1', 'sco.2',
  'sco.2.promotion.relegation', 'sco.tennents', 'sco.tennents_qual', 'sco.challenge', 'sco.cis', 'sco.1.promotion.relegation',
  'uru.2', 'rsa.1', 'esp.copa_de_la_reina', 'esp.copa_del_rey', 'esp.2', 'esp.w.1',
  'esp.super_cup', 'swe.1', 'swe.1.promotion.relegation', 'por.taca.portugal', 'esp.joan_gamper', 'usa.open',
  'uefa.champions_qual', 'uefa.europa.conf_qual', 'uefa.europa_qual', 'uefa.euro', 'uefa.euro.u19', 'uefa.euro_u21',
  'uefa.euro_u21_qual', 'uefa.super_cup', 'uefa.wchampions', 'uefa.wchampions_qual', 'uefa.w.europa', 'uefa.weuro',
  'uefa.w.nations', 'fifa.friendly_u21', 'usa.usl.1', 'usa.usl.l1.cup', 'usa.usl.l1', 'usa.w.usl.1',
  'ven.1', 'caf.w.nations', 'fifa.friendly.w', 'fifa.w.olympics',
];
