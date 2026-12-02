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

/**
 * What a leg's league code means: the abbreviation the app shows, and the ESPN
 * slug the referee needs to read that day's scoreboard. Copied from
 * `src/lib/leagues.ts` — every competition the app lists — and kept identical
 * by a test, so a leg from any of them is decided instead of dropped.
 */
export const LEAGUE_SLUGS = {
  AAQ: 'afc.cupq', AC2: 'afc.cup', AC3: 'afc.champions_qual', AC4: 'afc.cup_qual', ACL: 'afc.champions', ACS: 'arg.copa_de_la_superliga',
  AFA: 'afc.asian.cup', AFN: 'caf.nations', ALE: 'ger.1', ALM: 'aus.1', ALP: 'arg.1', ALW: 'aus.w.1',
  ANB: 'arg.2', ANC: 'caf.championship', ANQ: 'caf.nations_qual', APB: 'arg.3', AR2: 'arg.trofeo_de_la_campeones', AR3: 'global.gulf_cup',
  ARC: 'global.arnold.clark_cup', ARG: 'arg.supercopa', ARI: 'arg.supercopa.internacional', ASC: 'aff.championship', AUT: 'aut.1', AWS: 'afc.w.asian.cup',
  BCC: 'bra.camp.carioca', BCG: 'bra.camp.gaucho', BCM: 'bra.camp.mineiro', BCP: 'bra.camp.paulista', BEL: 'bel.1', BL2: 'bol.1',
  BLP: 'bol.ply.rel', BPL: 'bel.promotion.relegation', BRR: 'bra.supercopa_do_brazil', BRS: 'bra.1', BSB: 'bra.2', CAC: 'caf.confed',
  CAF: 'conmebol.america.femenina', CAM: 'campeones.cup', CCA: 'concacaf.central.american.cup', CCL: 'caf.champions', CGQ: 'concacaf.gold_qual', CHI: 'chi.super_cup',
  CHL: 'chn.1', CLF: 'club.friendly', CLP: 'chn.1.promotion.relegation', CNL: 'concacaf.nations.league', CO2: 'arg.copa', CO3: 'chi.copa_chi',
  CO4: 'col.superliga', CO5: 'col.copa', CO6: 'bol.copa', CO7: 'concacaf.champions_cup', CO8: 'caf.cosafa', COA: 'conmebol.america',
  COB: 'bra.copa_do_brazil', COC: 'concacaf.champions', COG: 'concacaf.gold', COI: 'ita.coppa_italia', COL: 'conmebol.libertadores', CON: 'concacaf.confederations_playoff',
  COP: 'col.1', COR: 'conmebol.recopa', COS: 'conmebol.sudamericana', CP2: 'chi.1.promotion.relegation', CPD: 'chi.1', CPO: 'fifa.conmebol.olympicsq',
  CRP: 'crc.1', CU2: 'global.club_challenge', CUC: 'global.finalissima', CUT: 'concacaf.u23', CUU: 'global.u20.intercontinental_cup', CUW: 'global.w.finalissima',
  CW2: 'concacaf.w.champions_cup', CWC: 'concacaf.womens.championship', CWG: 'concacaf.w.gold', CWS: 'fifa.w.concacaf.olympicsq', DAS: 'den.1', DEP: 'ned.playoff.relegation',
  DJC: 'ned.supercup', DK2: 'ned.w.knvb_cup', DKB: 'ned.cup', DKK: 'ned.2', DTD: 'ned.3.promotion.relegation', DVE: 'ned.w.1',
  EFC: 'eng.charity', EFQ: 'eng.fa_qual', ELC: 'eng.2', ELO: 'eng.3', ELT: 'eng.4', EMI: 'friendly.emirates_cup',
  ENC: 'eng.league_cup', ENE: 'eng.trophy', ENF: 'eng.fa', ENL: 'eng.5', ESC: 'sco.1', ESP: 'esp.1',
  EUQ: 'uefa.euroq', EW2: 'eng.w.promotion.relegation', EW3: 'eng.w.fa', EWP: 'eng.w.league_cup', EWS: 'eng.w.1', FCW: 'fifa.cwc',
  FII: 'fifa.intercontinental_cup', FIW: 'fifa.world', FL1: 'fra.1.promotion.relegation', FL2: 'fra.2', FPL: 'fra.w.1', FR2: 'fra.coupe_de_france',
  FRA: 'fra.1', FTD: 'fra.super_cup', FU1: 'fifa.world.u17', FU2: 'fifa.world.u20', FU3: 'fifa.wworld.u17', FW2: 'fifa.w.champions_cup',
  FW3: 'fifa.wworldq.uefa', FW4: 'fifa.worldq.concacaf', FW5: 'fifa.worldq.afc', FW6: 'fifa.worldq.caf', FW7: 'fifa.worldq.conmebol', FW8: 'fifa.worldq.ofc',
  FW9: 'fifa.wwcq.ply', FWQ: 'fifa.wcq.ply', FWS: 'fifa.wwc', G2B: 'ger.2', GB2: 'ger.2.promotion.relegation', GBP: 'ger.playoff.relegation',
  GER: 'ger.dfb_pokal', GES: 'ger.super_cup', GLN: 'gua.1', GRE: 'gre.1', HER: 'fifa.shebelieves', HLN: 'hon.1',
  HOL: 'ned.1', IFL: 'ind.2', INF: 'fifa.friendly', ING: 'eng.1', INI: 'fifa.intercontinental.cup', INL: 'ind.1',
  ISB: 'ita.2', ITA: 'ita.1', ITS: 'ita.super_cup', JJ2: 'jpn.1', JJL: 'jpn.world_challenge', JOG: 'esp.joan_gamper',
  LAU: 'uru.1', LEA: 'concacaf.leagues.cup', LIE: 'ecu.1', MCC: 'mex.campeon', ML2: 'mex.w.1', MLB: 'mex.1',
  MLE: 'mex.2', MLS: 'usa.1', MS2: 'fifa.concacaf.olympicsq', MSO: 'fifa.olympics', NEP: 'nor.1.promotion.relegation', NFF: 'nonfifa',
  NMS: 'usa.ncaa.m.1', NOE: 'nor.1', NOL: 'can.w.nsl', NW2: 'usa.ncaa.w.1', NWC: 'usa.nwsl.cup', NWS: 'usa.nwsl',
  PAR: 'par.1.supercopa', PIN: 'global.pinatar_cup', PL1: 'per.1', POR: 'por.1', PPD: 'par.1', PPL: 'por.1.promotion.relegation',
  RP2: 'rus.1.promotion.relegation', RPL: 'rus.1', SA2: 'rsa.1', SAC: 'afc.saff.championship', SAP: 'swe.1.promotion.relegation', SCC: 'sco.2',
  SCD: 'esp.copa_del_rey', SCL: 'sco.cis', SCO: 'sco.tennents', SCP: 'sco.2.promotion.relegation', SCQ: 'sco.tennents_qual', SCR: 'esp.copa_de_la_reina',
  SDU: 'uru.2', SKS: 'ksa.kings.cup', SL2: 'esp.2', SLC: 'sco.challenge', SLF: 'esp.w.1', SPA: 'esp.super_cup',
  SPD: 'slv.1', SPL: 'ksa.1', SPP: 'sco.1.promotion.relegation', SWA: 'swe.1', TAP: 'por.taca.portugal', TUR: 'tur.1',
  U2I: 'fifa.friendly_u21', UC2: 'uefa.champions_qual', UC3: 'uefa.europa.conf_qual', UCL: 'uefa.champions', UE2: 'uefa.europa_qual', UE3: 'uefa.euro_u21_qual',
  UE4: 'uefa.euro.u19', UEC: 'uefa.euro', UECL: 'uefa.europa.conf', UEF: 'uefa.super_cup', UEL: 'uefa.europa', UEU: 'uefa.euro_u21',
  ULO: 'usa.usl.l1', UNL: 'uefa.nations', US2: 'usa.usl.l1.cup', USC: 'usa.usl.1', USL: 'usa.w.usl.1', USO: 'usa.open',
  UW2: 'uefa.w.nations', UW3: 'uefa.wchampions_qual', UW4: 'uefa.weuro', UW5: 'uefa.w.europa', UWS: 'uefa.wchampions', VPD: 'ven.1',
  WCQ: 'fifa.worldq.uefa', WSA: 'caf.w.nations', WSI: 'fifa.friendly.w', WSO: 'fifa.w.olympics',
};
