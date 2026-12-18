import { useSyncExternalStore } from 'react';

/**
 * The app's two languages. Portuguese is the source language: every key in
 * `EN` is the Portuguese sentence as it appears in the code. A missing key
 * falls back to Portuguese, so the English UI can never come out empty.
 */
export type Lang = 'pt' | 'en';

const KEY = 'betbet.lang.v1';

function detect(): Lang {
  try {
    // Tests run in a DOM shim whose navigator is en-US; the suite asserts the
    // Portuguese source strings, so tests always start in Portuguese.
    if (import.meta.env?.MODE === 'test') return 'pt';
    const saved = localStorage.getItem(KEY);
    if (saved === 'en' || saved === 'pt') return saved;
    const nav = typeof navigator !== 'undefined' ? String(navigator.language || '') : '';
    return nav && !nav.toLowerCase().startsWith('pt') ? 'en' : 'pt';
  } catch {
    return 'pt';
  }
}

let current: Lang = detect();
const listeners = new Set<() => void>();

function applyDocumentLang() {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = current === 'pt' ? 'pt-PT' : 'en';
    document.title = current === 'pt' ? 'BetBet — apostas simuladas' : 'BetBet — simulated bets';
  }
}
applyDocumentLang();

export function getLang(): Lang {
  return current;
}

export function locale(): string {
  return current === 'pt' ? 'pt-PT' : 'en-GB';
}

/** Lisbon time is the app's clock in both languages. */
export function setLang(lang: Lang) {
  if (lang === current) return;
  current = lang;
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    /* storage may be unavailable */
  }
  applyDocumentLang();
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useLang(): Lang {
  return useSyncExternalStore(subscribe, () => current, () => current);
}

/** Translate one Portuguese sentence, with `{name}` placeholders. */
export function t(pt: string, vars?: Record<string, string | number>): string {
  const out = current === 'en' ? EN[pt] ?? pt : pt;
  if (!vars) return out;
  return out.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
  );
}

/** Portuguese sentence → English sentence. Keys must match the source exactly. */
export const EN: Record<string, string> = {
  // Language selector
  'Idioma': 'Language',

  // Gate / entry
  'Liga de apostas simuladas entre amigos': 'Simulated betting league among friends',
  'Criar conta': 'Create account',
  'Entrar': 'Log in',
  'Nome': 'Name',
  'Como te chamas': 'What is your name',
  'O nome no ranking': 'Your leaderboard name',
  '4 a 6 dígitos': '4 to 6 digits',
  'A entrar…': 'Logging in…',
  'Criar conta e entrar': 'Create account and log in',
  'A tua banca de {pts} pts sobe para a conta e passa a contar para o ranking.':
    'Your {pts} pt bankroll moves to the account and starts counting for the leaderboard.',
  'Entrar traz para este dispositivo a banca guardada na conta.':
    'Logging in brings the bankroll stored in the account to this device.',
  'Como se joga': 'How to play',
  'Todos começam com 100 pontos e apostam nos jogos reais que a app mostra.':
    'Everyone starts with 100 points and bets on the real matches the app shows.',
  'O XP é o lucro de cada bilhete dividido por 10: o ganho soma o prémio menos a aposta, o perdido desconta a aposta.':
    'XP is each ticket’s profit divided by 10: a win adds the payout minus the stake, a loss deducts the stake.',
  'Um bilhete anulado não conta. O XP pode ficar negativo. Sobe quem soma mais XP.':
    'A void ticket does not count. XP can go negative. Whoever earns the most XP climbs.',
  'A banca da conta não pôde ser lida': 'The account bankroll could not be read',
  'Não foi possível falar com o servidor': 'Could not reach the server',

  // Navigation
  'Jogos': 'Matches',
  'Ao vivo': 'Live',
  'Bilhete': 'Slip',
  'Ranking': 'Leaderboard',
  'Sala': 'Room',
  'Conta': 'Account',

  // Onboarding
  'Pontos': 'Points',
  'Começas com 100 pontos. Cada bilhete custa pontos e, se ganhar, traz pontos de volta. É um simulador entre amigos, sem dinheiro real.':
    'You start with 100 points. Each ticket costs points and, if it wins, brings points back. It is a simulator among friends, with no real money.',
  'Odds por confirmar': 'Unconfirmed odds',
  'Quando o servidor ainda não confirmou as odds, aparecem como "por confirmar". Podes apostar na mesma, mas tens de confirmar com um toque extra.':
    'When the server has not confirmed the odds yet, they appear as “unconfirmed”. You can still bet, but you must confirm with an extra tap.',
  'Conta e sincronização': 'Account and sync',
  'Cria conta com nome, nickname e PIN. A banca e o histórico sobem para o servidor e o XP vem dos bilhetes que ele fecha. Entras com nickname e PIN em qualquer telemóvel.':
    'Create an account with a name, nickname and PIN. Your bankroll and history go to the server and XP comes from the tickets it closes. Log in with your nickname and PIN on any phone.',
  'Saltar': 'Skip',
  'Anterior': 'Back',
  'Seguinte': 'Next',
  'Começar': 'Start',

  // App shared
  'APOSTAS SIMULADAS': 'SIMULATED BETS',
  'Odds atualizadas': 'Odds updated',
  'Sem ligação à ESPN': 'No connection to ESPN',
  'Puxa para atualizar': 'Pull to refresh',
  'Larga para atualizar': 'Release to refresh',
  'A atualizar…': 'Updating…',
  'Resultados por confirmar': 'Results pending confirmation',
  'Resultados actualizados {when}': 'Results updated {when}',
  'Actualizar resultados': 'Refresh results',
  'A TUA BANCA': 'YOUR BANKROLL',
  'ODDS REAIS': 'REAL ODDS',
  'PONTOS': 'POINTS',
  'EM JOGO': 'IN PLAY',
  'APOSTAS': 'BETS',
  'PICO': 'PEAK',
  '{n} EM DIRETO': '{n} LIVE',
  'SEM LIGAÇÃO · DADOS EM CACHE': 'OFFLINE · CACHED DATA',
  'ATUALIZADO {time}': 'UPDATED {time}',
  'TODAS': 'ALL',
  'HOJE': 'TODAY',
  'AMANHÃ': 'TOMORROW',
  'ONTEM': 'YESTERDAY',
  'Hoje': 'Today',
  'Amanhã': 'Tomorrow',
  'Ontem': 'Yesterday',
  'Sem jogos': 'No matches',
  'Não há partidas neste dia. Experimenta outro dia.': 'There are no matches on this day. Try another day.',
  'Não deu para carregar': 'Could not load',
  'O feed não respondeu para este dia. Tenta outra vez.': 'The feed did not answer for this day. Try again.',
  'Tentar de novo': 'Try again',
  'Sem resultado': 'No result',
  'Terminados': 'Finished',
  'Ver menos': 'Show less',
  'Ver os {n} terminados': 'Show all {n} finished',
  'As odds ao vivo recalculam a cada 30 segundos com o resultado e o minuto de jogo. Com os alertas ativos, cada golo avisa-te.':
    'Live odds recalculate every 30 seconds with the score and match minute. With alerts on, every goal notifies you.',
  'Nenhum jogo em curso': 'No matches in play',
  'O próximo arranca hoje às {time} — {home} vs {away}.':
    'The next one starts today at {time} — {home} vs {away}.',
  'O próximo arranca em breve às {time} — {home} vs {away}.':
    'The next one starts soon at {time} — {home} vs {away}.',
  'Assim que houver jogos em curso, aparecem aqui com mercados a mexer.':
    'As soon as matches are in play, they appear here with moving markets.',
  'Ficaste sem pontos': 'You ran out of points',
  'Recebe {n} pts para voltares a apostar. As missões de hoje também dão pontos e não pedem banca.':
    'Get {n} pts to bet again. Today’s missions also give points and need no bankroll.',
  'Já recebeste a banca de recurso hoje. Volta amanhã ou ganha pontos com as missões de hoje.':
    'You already received today’s rescue bankroll. Come back tomorrow or earn points with today’s missions.',
  '{n} seleção': '{n} selection',
  '{n} seleções': '{n} selections',
  'Abrir bilhete ›': 'Open slip ›',
  'Avisos': 'Notices',
  'Avisos · {n} por ler': 'Notices · {n} unread',
  'Sincronizar com o servidor?': 'Sync with the server?',
  'A banca da conta é diferente da deste dispositivo. Ao sincronizar, a versão do servidor substitui a local.':
    'The account bankroll differs from this device’s. When you sync, the server version replaces the local one.',
  'A sincronizar…': 'Syncing…',
  'Sim': 'Yes',
  'Múltipla ajustada: uma competição saiu da lista': 'Multiple adjusted: a competition left the list',
  'Removido do bilhete': 'Removed from slip',
  'Adicionado ao bilhete': 'Added to slip',
  'Jogo já começou — remove essa seleção do bilhete': 'Match already started — remove that selection from the slip',
  'Define um valor para apostar': 'Set a stake to bet',
  'Define o valor da múltipla': 'Set the multiple stake',
  'Não foi possível registar a aposta': 'Could not register the bet',
  'Múltipla confirmada': 'Multiple confirmed',
  'Apostas confirmadas': 'Bets confirmed',
  'Sem resultados novos': 'No new results',
  'Fecho indisponível': 'Cash out unavailable',
  'Aposta fechada · +{n} pts': 'Bet cashed out · +{n} pts',
  'Backup pronto para guardar': 'Backup ready to save',
  'Backup copiado': 'Backup copied',
  'Não foi possível exportar o backup': 'Could not export the backup',
  'Backup inválido': 'Invalid backup',
  'Backup restaurado · {n} apostas': 'Backup restored · {n} bets',
  'A banca de recurso já foi usada hoje': 'Today’s rescue bankroll was already used',
  'Banca de recurso · +{n} pts': 'Rescue bankroll · +{n} pts',
  'Missão completa · +{n} pts': 'Mission complete · +{n} pts',
  'Bilhete ganho · +{n} pts': 'Ticket won · +{n} pts',
  'Aposta perdida · {n} resolvida': 'Bet lost · {n} settled',
  'Aposta perdida · {n} resolvidas': 'Bet lost · {n} settled',
  'Golo · {line}': 'Goal · {line}',
  'Golo!': 'Goal!',
  'GOLO {when}': 'GOAL {when}',
  'Bónus diário +{n} pts · dia {streak}': 'Daily bonus +{n} pts · day {streak}',
  'Conquista desbloqueada · +{n} pts': 'Achievement unlocked · +{n} pts',
  'As apostas fecharam ao apito inicial': 'Betting closed at kick-off',
  'Mercado indisponível': 'Market unavailable',
  'Banca reiniciada': 'Bankroll reset',
  'Reiniciar a banca com 100 pontos? O histórico, missões e conquistas são apagados.':
    'Reset the bankroll to 100 points? History, missions and achievements are erased.',
  '{n} pessoas com aposta em aberto': '{n} people with an open bet',
  'Este jogo não se realizou.': 'This match was not played.',
  'Jogo terminado.': 'Match finished.',
  'Sem mercado disponível para este jogo.': 'No market available for this match.',
  'ADIADO': 'POSTPONED',
  'CANCELADO': 'CANCELLED',
  'ABANDONADO': 'ABANDONED',
  'FINAL': 'FULL TIME',
  'Sem mercado': 'No market',
  'Jogo já começou': 'Match already started',
  'Jogo terminado': 'Match finished',
  'Linha de golos resolvida': 'Goal line settled',
  'POR CONFIRMAR': 'UNCONFIRMED',
  'Odds por confirmar — vais ter de confirmar antes de apostar.':
    'Unconfirmed odds — you must confirm before betting.',
  'O feed não está confirmado: ou não confirma há mais de {min} minutos, ou não foi possível falar com o servidor. As odds podem ter mudado; o bilhete fica registado com as que vês agora.':
    'The feed is not confirmed: either it has not confirmed for more than {min} minutes, or the server could not be reached. The odds may have changed; the slip is recorded with the ones you see now.',
  'Sem contacto com o servidor — as odds podem estar velhas.':
    'No contact with the server — the odds may be old.',
  'Servidor no limite — as odds vêm da última cópia e podem estar atrasadas.':
    'Server at its limit — the odds come from the last copy and may be delayed.',
  'Odds não confirmadas agora: o servidor está no limite e devolveu a placa que já tinha. Tenta daqui a pouco.':
    'Odds not confirmed now: the server is at its limit and returned the board it already had. Try again shortly.',
  'ODDS POR CONFIRMAR': 'UNCONFIRMED ODDS',
  'Apostar mesmo assim?': 'Bet anyway?',
  'O bilhete leva {n} pts.': 'The slip takes {n} pts.',
  'Apostar mesmo assim': 'Bet anyway',
  'Cancelar': 'Cancel',
  'Fechar': 'Close',
  'Fechar avisos': 'Close notices',
  'BETBET · AVISOS': 'BETBET · NOTICES',
  'Sem avisos': 'No notices',
  '{n} aviso guardado': '{n} notice saved',
  '{n} avisos guardados': '{n} notices saved',
  'Quando um bilhete fechar, uma perna for anulada ou uma múltipla mudar de odd, o aviso fica aqui — mesmo que o telemóvel não toque.':
    'When a ticket closes, a leg is voided or a multiple changes odds, the notice stays here — even if the phone does not ring.',
  'Fechar recibo': 'Close receipt',
  'BETBET · RECIBO': 'BETBET · RECEIPT',
  'Múltipla': 'Multiple',
  'Confirmado': 'Confirmed',
  'Em aberto': 'Open',
  'Ganha': 'Won',
  'Perdida': 'Lost',
  'Fechada': 'Cashed out',
  'Devolvida': 'Refunded',
  'Aberta': 'Open',
  'Odd combinada': 'Combined odd',
  'Total apostado': 'Total staked',
  'Retorno potencial': 'Potential return',
  'Pago': 'Paid',
  'Remover': 'Remove',
  'Valor da aposta': 'Stake',
  'Valor da múltipla': 'Multiple stake',
  'Bilhete vazio': 'Empty slip',
  'Toca numa odd para adicionar uma seleção. Podes jogar cada seleção sozinha ou juntar tudo numa múltipla com odd combinada.':
    'Tap an odd to add a selection. You can play each selection on its own or combine them in a multiple with a combined odd.',
  'Ver jogos': 'Browse matches',
  'Tipo de aposta': 'Bet type',
  'Simples': 'Single',
  'Saldo {n} pts': 'Balance {n} pts',
  'Jogo já começou — remove esta seleção.': 'Match already started — remove this selection.',
  'Mercado fechado — remove esta seleção.': 'Market closed — remove this selection.',
  'Duas seleções do mesmo jogo não podem combinar. Remove uma delas.':
    'Two selections from the same match cannot be combined. Remove one of them.',
  'Um jogo já começou — remove essa seleção para confirmar. Nenhum bilhete é aceite depois do apito.':
    'One match has already started — remove that selection to confirm. No ticket is accepted after kick-off.',
  '{n} jogos já começaram — remove essas seleções para confirmar. Nenhum bilhete é aceite depois do apito.':
    '{n} matches have already started — remove those selections to confirm. No ticket is accepted after kick-off.',
  'Saldo insuficiente': 'Insufficient balance',
  'XP para o ranking': 'XP for the leaderboard',
  'Se ganhar': 'If it wins',
  'Se perder': 'If it loses',
  'Confirmar múltipla': 'Confirm multiple',
  'Confirmar apostas': 'Confirm bets',
  'Odds bloqueadas no momento da confirmação. Sem dinheiro real — só pontos.':
    'Odds are locked at confirmation. No real money — points only.',
  // Match sheet / markets
  'Estádio': 'Stadium',
  'Ao minuto': 'Minute',
  'Final': 'Full time',
  'Início': 'Kick-off',
  'Golo': 'Goal',
  'Golos': 'Goals',
  'Linha': 'Line',
  'Eventos': 'Events',
  'Resultado final': 'Match result',
  'Dupla chance': 'Double chance',
  'Total de golos': 'Total goals',
  'Ambas marcam': 'Both teams to score',
  '1X2': '1X2',
  'Handicap': 'Handicap',
  'Golos por equipa': 'Team goals',
  'Vitória {team}': '{team} to win',
  'Empate': 'Draw',
  'Mais de 2,5 golos': 'Over 2.5 goals',
  'Menos de 2,5 golos': 'Under 2.5 goals',
  'Ambas marcam: Sim': 'Both teams to score: Yes',
  'Ambas marcam: Não': 'Both teams to score: No',
  'Dupla chance 1X ({team})': 'Double chance 1X ({team})',
  'Dupla chance 12 (sem empate)': 'Double chance 12 (no draw)',
  'Dupla chance X2 ({team})': 'Double chance X2 ({team})',
  '{team} −1 golo': '{team} −1 goal',
  '{team} +1 golo': '{team} +1 goal',
  '{team} +1,5 golos': '{team} +1.5 goals',
  'SIM': 'YES',
  'NÃO': 'NO',
  'Golos 2,5': 'Goals 2.5',
  'C +1,5': 'H +1.5',
  'F +1,5': 'A +1.5',
  'Odds ao vivo': 'Live odds',
  'golos': 'goals',
  'REAL': 'REAL',
  'DERIVADO': 'DERIVADO',
  'AO VIVO': 'LIVE',
  'valor': 'value',
  // Chat
  'SALA DA LIGA': 'LEAGUE ROOM',
  'ATUALIZAR': 'REFRESH',
  'Sem ligação à sala.': 'No connection to the room.',
  'Uma conversa para todos os participantes da liga. As mensagens ficam no servidor; o administrador pode apagar uma que não devia estar aqui.':
    'One conversation for every league participant. Messages stay on the server; the admin can delete one that should not be here.',
  '{n} mensagens no máximo': 'up to {n} messages',
  '{n} de {total} mensagens': '{n} of {total} messages',
  'as mais antigas são apagadas': 'the oldest are deleted',
  'A abrir a sala…': 'Opening the room…',
  'Ainda ninguém disse nada. Abre a conversa.': 'Nobody has said anything yet. Start the conversation.',
  ' (tu)': ' (you)',
  'Escreve uma mensagem…': 'Write a message…',
  'Mensagem': 'Message',
  'A ENVIAR': 'SENDING',
  'ENVIAR': 'SEND',
  'Não foi possível enviar.': 'Could not send.',
  // Ranking
  'A TUA POSIÇÃO': 'YOUR POSITION',
  'Divisão {n}': 'Division {n}',
  'Sobe': 'Up',
  'Desce': 'Down',
  'Fica': 'Stays',
  'VIT': 'W',
  'Sem ligação ao ranking. Tenta outra vez.': 'No connection to the leaderboard. Try again.',
  '{n} vitórias em {settled} bilhetes · {team} participantes':
    '{n} wins in {settled} tickets · {team} participants',
  'Ainda sem posição · {team} participantes': 'No position yet · {team} participants',
  'Semana: {week} XP · Mês: {month} XP · Troféus: {trophies}':
    'Week: {week} XP · Month: {month} XP · Trophies: {trophies}',
  'DIVISÃO': 'DIVISION',
  'XP TOTAL': 'TOTAL XP',
  'VITÓRIAS': 'WINS',
  'Fecho: domingo às 23:59, hora de Lisboa.': 'Closes: Sunday at 23:59, Lisbon time.',
  'RANKING DA LIGA': 'LEAGUE LEADERBOARD',
  'A ATUALIZAR': 'UPDATING',
  'SEMANAL': 'WEEKLY',
  'MENSAL': 'MONTHLY',
  'GERAL': 'OVERALL',
  'Ainda só tu': 'Only you so far',
  'Partilha a app com os amigos: cada um cria conta com nome, nickname e PIN e aparece aqui.':
    'Share the app with your friends: each one creates an account with a name, nickname and PIN and appears here.',
  'DIVISÃO {n}': 'DIVISION {n}',
  '{n} jogadores': '{n} players',
  'XP SEM': 'WK XP',
  'XP MÊS': 'MO XP',
  '{n} lugares de subida': '{n} promotion places',
  '{n} lugares de descida': '{n} relegation places',
  'Como se ganha XP': 'How you earn XP',
  'Bilhete ganho': 'Won ticket',
  '(prémio − aposta) ÷ 10': '(payout − stake) ÷ 10',
  'Bilhete perdido': 'Lost ticket',
  '−(aposta ÷ 10)': '−(stake ÷ 10)',
  'Bilhete anulado': 'Void ticket',
  'Quando conta': 'When it counts',
  'Só quando o servidor fecha com o resultado oficial': 'Only when the server closes it with the official result',
  'Sem cap nem arredondamento: o XP é o lucro do bilhete dividido por 10. O lucro pode ser negativo. Uma perna anulada conta como odd 1. Editar a banca no dispositivo não mexe no ranking. A regra do lucro conta a partir de 21 de dezembro de 2026; as semanas anteriores mantêm o XP antigo.':
    'No cap and no rounding: XP is the ticket’s profit divided by 10. Profit can be negative. A void leg counts as odd 1. Editing the bankroll on the device does not change the leaderboard. The profit rule applies from 21 December 2026; earlier weeks keep the old XP.',
  'Divisão': 'Division',
  'Estás na {division}. As divisões são definidas pelo ranking global de XP: posições 1–10 na 1.ª divisão, 11–20 na 2.ª, e assim sucessivamente.':
    'You are in {division}. Divisions are set by the overall XP leaderboard: positions 1–10 in the 1st division, 11–20 in the 2nd, and so on.',
  'Liga semanal (Seg 00:00 → Dom 23:59, hora de Lisboa): no fim de cada semana os primeiros de cada divisão sobem e os últimos descem (só se a divisão tiver 10 ou mais jogadores). A 1.ª divisão não sobe, porque não há nenhuma acima. A última divisão não desce, porque não há nenhuma abaixo. Precisas de ter liquidado pelo menos 1 bilhete para subir; jogadores inativos ficam no fundo e descem, e o número de descidas é limitado aos ativos disponíveis na divisão de baixo. Os primeiros de cada divisão recebem prémio mesmo com XP negativo (1.ª divisão 100/50/25 pts, 2.ª divisão 25/12 pts, restantes 12/6 pts).':
    'Weekly league (Mon 00:00 → Sun 23:59, Lisbon time): at the end of each week the top players of each division go up and the bottom players go down (only if the division has 10 or more players). The 1st division does not go up, because there is none above it. The last division does not go down, because there is none below it. You need at least 1 settled ticket to go up; inactive players stay at the bottom and go down, and the number of relegations is limited to the active players available in the division below. The top players of each division get a prize even with negative XP (1st division 100/50/25 pts, 2nd division 25/12 pts, others 12/6 pts).',
  'Liga mensal (dia 1 → último dia do mês): o XP conta ponderado pela divisão — quanto maior a divisão, menor o peso (peso = max(0,1 ; 1 − (divisão − 1) × 0,1)). Assim, jogar em divisões altas vale mais para o mês. No fim do mês os 3 primeiros do ranking mensal ganham 200/100/50 pts de prémio e um troféu. Os prémios são creditados na banca.':
    'Monthly league (day 1 → last day of the month): XP counts weighted by division — the higher the division, the lower the weight (weight = max(0.1 ; 1 − (division − 1) × 0.1)). So playing in higher divisions is worth more for the month. At the end of the month the top 3 of the monthly leaderboard win 200/100/50 pts and a trophy. Prizes are credited to the bankroll.',
  'O XP só conta os bilhetes que o servidor fecha com o resultado oficial, por isso não se escreve à mão: editar a banca no dispositivo não mexe no ranking. O horário é confirmado no calendário da ESPN: um bilhete que chega mais de dez minutos depois do apito inicial real, ou que o calendário não mostra, não conta. Uma perna anulada fecha o bilhete e conta como odd 1.':
    'XP only counts tickets the server closes with the official result, so it cannot be typed in by hand: editing the bankroll on the device does not change the leaderboard. Kick-off time is confirmed in the ESPN calendar: a ticket that arrives more than ten minutes after the real kick-off, or that the calendar does not show, does not count. A void leg closes the ticket and counts as odd 1.',
  'Sem bilhetes fechados esta semana: desces de divisão.': 'No tickets settled this week: you go down a division.',
  'Sem bilhetes fechados esta semana: ficas na divisão.': 'No tickets settled this week: you stay in the division.',
  'Zona de subida: sobes se a semana acabar agora.': 'Promotion zone: you go up if the week ended now.',
  'Faltam {gap} XP para o último lugar de subida.': '{gap} XP short of the last promotion place.',
  'Estás empatado com o último lugar de subida. O desempate decide.':
    'You are tied with the last promotion place. The tie-break decides.',
  'Zona de descida: faltam {gap} XP para sair.': 'Relegation zone: {gap} XP needed to get out.',
  'Zona de descida: precisas de mais XP do que o último lugar seguro.':
    'Relegation zone: you need more XP than the last safe place.',
  'Tens {margin} XP de margem para a descida.': 'You have {margin} XP of cushion above relegation.',
  // Player card
  'EM ABERTO': 'OPEN',
  'GANHO': 'WON',
  'PERDIDO': 'LOST',
  'ANULADO': 'VOID',
  'Múltipla · {n} jogos': 'Multiple · {n} matches',
  'Resultado final: {score}': 'Final score: {score}',
  '{xp} XP no ranking': '{xp} XP on the leaderboard',
  'Não contou para o ranking': 'Did not count for the leaderboard',
  'Não foi possível abrir este perfil.': 'Could not open this profile.',
  'A abrir o perfil…': 'Opening profile…',
  'Perfil indisponível.': 'Profile unavailable.',
  '{n} vitórias em {settled} bilhetes · {trophies} troféus':
    '{n} wins in {settled} tickets · {trophies} trophies',
  'APOSTAS EM ABERTO': 'OPEN BETS',
  'Sem apostas em aberto.': 'No open bets.',
  'HISTÓRICO': 'HISTORY',
  'Ainda sem bilhetes fechados.': 'No settled tickets yet.',
  // Account / stats / missions / achievements
  'Evolução da banca': 'Bankroll progression',
  'Início {n} pts': 'Start {n} pts',
  'Múltipla em aberto': 'Open multiple',
  'Aposta em aberto': 'Open bet',
  'Fazer 2 apostas hoje': 'Place 2 bets today',
  'Ganhar uma aposta hoje': 'Win a bet today',
  'Apostar em 2 ligas diferentes': 'Bet on 2 different leagues',
  'Consultar 3 jogos': 'View 3 matches',
  'Atualizar as odds': 'Refresh the odds',
  'Primeira aposta': 'First bet',
  'Confirma o teu primeiro bilhete': 'Confirm your first ticket',
  'Combinador': 'Accumulator',
  'Confirma uma múltipla': 'Confirm a multiple',
  'Odd alta': 'High odd',
  'Ganha uma aposta com odd 5,00 ou mais': 'Win a bet with odd 5.00 or more',
  'Banca a crescer': 'Growing bankroll',
  'Chega aos 150 pontos': 'Reach 150 points',
  'Sangue frio': 'Ice cold',
  'Fecha uma aposta antes do fim': 'Cash out a bet before the end',
  'Em chamada': 'On a streak',
  'Ganha 3 apostas seguidas': 'Win 3 bets in a row',
  'Apostas abertas': 'Open bets',
  'A CONFIRMAR RESULTADO': 'CONFIRMING RESULT',
  'A fechar…': 'Cashing out…',
  'Confirmar': 'Confirm',
  'A pedir…': 'Requesting…',
  'A confirmar': 'Confirming',
  'Última varredura falhou antes de pedir resultados': 'Last sweep failed before asking for results',
  'Última varredura · {groups} · {fetched} · {failed}':
    'Last sweep · {groups} · {fetched} · {failed}',
  '{n} grupo': '{n} group',
  '{n} grupos': '{n} groups',
  '{n} respondeu': '{n} answered',
  '{n} responderam': '{n} answered',
  '{n} falhou': '{n} failed',
  '{n} falharam': '{n} failed',
  'Desempenho': 'Performance',
  '{n} apostas': '{n} bets',
  'Lucro / prejuízo': 'Profit / loss',
  'Acertos / falhas': 'Wins / losses',
  'Taxa de acerto': 'Win rate',
  'Melhor aposta (pts)': 'Best bet (pts)',
  'Melhor sequência': 'Best streak',
  'Missões de hoje': 'Today’s missions',
  'Feita': 'Done',
  'Conquistas': 'Achievements',
  'Por liga': 'By league',
  'Por mercado': 'By market',
  '{n} ap.': '{n} bets',
  'Histórico': 'History',
  'Ainda sem apostas': 'No bets yet',
  'Quando confirmares o primeiro bilhete, ele aparece aqui com o resultado assim que o jogo terminar.':
    'When you confirm your first ticket, it appears here with the result as soon as the match ends.',
  ' · devolvida': ' · refunded',
  'CONTA LIGADA · REV {n}': 'ACCOUNT LINKED · REV {n}',
  'Sincronizar': 'Sync',
  ' semana {week} · mês {month} · {trophies} troféus · {prize} pts prémio':
    ' week {week} · month {month} · {trophies} trophies · {prize} pts prize',
  'Fechos das semanas': 'Week closes',
  'Semana': 'Week',
  '#{rank} na divisão': '#{rank} in the division',
  'Subiste para a {n}ª divisão': 'You went up to the {n}th division',
  'Desceste para a {n}ª divisão': 'You went down to the {n}th division',
  'Ficaste na {n}ª divisão': 'You stayed in the {n}th division',
  'Sair da conta': 'Log out',
  'Apagar a conta?': 'Delete the account?',
  'A conta e a banca que está no servidor são apagadas e os outros dispositivos perdem a ligação. A banca deste dispositivo fica como está. Não há como desfazer.':
    'The account and the bankroll on the server are deleted and other devices lose the link. This device’s bankroll stays as it is. There is no undo.',
  'A apagar…': 'Deleting…',
  'Apagar conta': 'Delete account',
  'Duas versões desta banca': 'Two versions of this bankroll',
  'Escolhe qual fica; a outra é substituída.': 'Choose which one stays; the other is replaced.',
  'Usar a da conta': 'Use the account one',
  'Ficar com esta': 'Keep this one',
  'Exporta a banca, o histórico, as missões e as conquistas num ficheiro de texto. Serve para mudar de telemóvel ou recuperar depois de limpar os dados da app.':
    'Export the bankroll, history, missions and achievements in a text file. Use it to change phones or recover after clearing the app data.',
  'Exportar backup': 'Export backup',
  'Cola aqui um backup (JSON) para restaurar': 'Paste a backup (JSON) here to restore',
  'Conteúdo do backup': 'Backup contents',
  'Colar': 'Paste',
  'Restaurar': 'Restore',
  'Restaurar este backup? A banca e o histórico atuais são substituídos.':
    'Restore this backup? The current bankroll and history are replaced.',
  'Definições': 'Settings',
  'Ativar alertas de golos': 'Enable goal alerts',
  'Ver as explicações outra vez': 'Show the tour again',
  'Vibração ao apostar': 'Vibration when betting',
  'Sobre a app': 'About the app',
  'BetBet é um simulador: apostas feitas com pontos, sem dinheiro real, entre amigos que criam conta com nome, nickname e PIN. Os jogos, resultados e odds chegam da API pública da ESPN; as odds 1X2 e de golos são as do mercado (DraftKings) e as restantes — ao vivo, dupla chance, ambas marcam, handicap e golos por equipa — são calculadas a partir dessas expectativas, do resultado e do minuto de jogo.':
    'BetBet is a simulator: bets made with points, no real money, among friends who create an account with a name, nickname and PIN. Matches, results and odds come from ESPN’s public API; 1X2 and goals odds are the market ones (DraftKings) and the others — live, double chance, both teams to score, handicap and team goals — are calculated from those expectations, the score and the match minute.',
  'A banca, o histórico, as missões e as conquistas ficam neste dispositivo e sobem para a conta sempre que mudam. O XP que aparece no ranking é calculado no servidor a partir dessa banca; «Apagar conta» remove a cópia guardada.':
    'The bankroll, history, missions and achievements stay on this device and go up to the account whenever they change. The XP shown on the leaderboard is calculated on the server from that bankroll; “Delete account” removes the stored copy.',
  'Reiniciar banca com {n} pontos': 'Reset bankroll to {n} points',
  'Sessão de @{nick}{name}. A banca vai para o servidor e o XP vem dos bilhetes que ele fecha: entra com o nickname e o PIN em qualquer telemóvel.':
    'Session for @{nick}{name}. The bankroll goes to the server and XP comes from the tickets it closes: log in with your nickname and PIN on any phone.',
  'Entra com o teu nickname e o teu PIN.': 'Log in with your nickname and PIN.',
  // Push settings
  'Este dispositivo ainda não está registado no servidor: os avisos não chegam.':
    'This device is not registered on the server yet: notices do not arrive.',
  '{n} dispositivo registado': '{n} device registered',
  '{n} dispositivos registados': '{n} devices registered',
  '{count}. Ainda não houve envios.': '{count}. No sends yet.',
  '{count}. Último envio {when} · entregue.': '{count}. Last send {when} · delivered.',
  '{count}. O último envio {when} falhou.': '{count}. Last send {when} failed.',
  '{count}. O último envio {when} falhou ({n} seguidos).':
    '{count}. Last send {when} failed ({n} in a row).',
  'Não foi possível activar os avisos neste browser.': 'Could not enable notices in this browser.',
  '{n} avisos guardados. Não deve chegar nada ao telemóvel agora.':
    '{n} notices saved. Nothing should arrive on the phone now.',
  'Não ficou nada guardado. Tenta outra vez.': 'Nothing was saved. Try again.',
  'Resumo enviado para {n} dispositivo. Deve ter chegado uma só notificação.':
    'Summary sent to {n} device. One single notification should have arrived.',
  'Resumo enviado para {n} dispositivos. Deve ter chegado uma só notificação.':
    'Summary sent to {n} devices. One single notification should have arrived.',
  'O serviço de notificações não aceitou o resumo. Fica guardado para uma nova tentativa no próximo minuto.':
    'The notification service did not accept the summary. It stays saved for a retry in the next minute.',
  'Nenhum dispositivo recebeu. Confirma que os avisos estão activos neste telemóvel.':
    'No device received it. Check that notices are enabled on this phone.',
  'Não foi possível completar o teste. Tenta outra vez.': 'Could not complete the test. Try again.',
  'Avisos de resultado': 'Result notices',
  'Quando um bilhete fecha, o telemóvel avisa-te mesmo com o site fechado. Os avisos são deste dispositivo e podem ser desligados aqui a qualquer momento.':
    'When a ticket closes, the phone notifies you even with the site closed. Notices belong to this device and can be turned off here at any time.',
  'Este browser não suporta avisos. No Android instala o site pelo Chrome (menu › Instalar app); no iPhone tens de o pôr no ecrã inicial (Safari › Partilhar › Adicionar ao ecrã inicial, iOS 16.4 ou mais recente). A app Android (APK) não recebe estes avisos.':
    'This browser does not support notices. On Android install the site through Chrome (menu › Install app); on iPhone add it to the home screen (Safari › Share › Add to Home Screen, iOS 16.4 or newer). The Android app (APK) does not receive these notices.',
  'A configurar…': 'Setting up…',
  'Desactivar avisos': 'Turn notices off',
  'Activar avisos': 'Turn notices on',
  'Os avisos estão bloqueados para este site. Autoriza-os nas definições do browser e recarrega a página.':
    'Notices are blocked for this site. Allow them in the browser settings and reload the page.',
  'O servidor ainda não tem as chaves de aviso configuradas.':
    'The server does not have the notice keys configured yet.',
  'Experimentar': 'Try it',
  'Guarda três avisos de exemplo como se fosse noite dentro — não deve chegar nada — e depois manda o resumo da manhã, que deve chegar como uma só notificação.':
    'Save three sample notices as if it were the middle of the night — nothing should arrive — then send the morning summary, which should arrive as one notification.',
  'A guardar…': 'Saving…',
  'Guardar como durante a noite': 'Save as overnight',
  'A enviar…': 'Sending…',
  'Enviar o resumo agora': 'Send the summary now',
  // Refund / notices / sync / errors
  'Bilhete devolvido': 'Ticket refunded',
  'Odd nova': 'New odd',
  '1 perna anulada': '1 leg voided',
  '{n} pernas anuladas': '{n} legs voided',
  'Devolvida: {cause} · +{n} pts': 'Refunded: {cause} · +{n} pts',
  'Devolvidas: {cause} · +{n} pts': 'Refunded: {cause} · +{n} pts',
  '{n} apostas devolvidas · +{pts} pts': '{n} bets refunded · +{pts} pts',
  'Devolvida: {cause}': 'Refunded: {cause}',
  'chegou depois do apito': 'arrived after kick-off',
  'foi feita com o jogo a começar': 'was placed as the match started',
  'o jogo foi adiado': 'the match was postponed',
  'o jogo não apareceu no calendário': 'the match did not appear in the calendar',
  'o resultado não chegou a tempo': 'the result did not arrive in time',
  'a competição saiu da lista': 'the competition left the list',
  'a perna não contou': 'the leg did not count',
  'Bilhete não registado · o servidor não confirmou a stake e as odds':
    'Ticket not registered · the server did not confirm the stake and odds',
  '{n} bilhetes não registados · o servidor não confirmou a stake e as odds':
    '{n} tickets not registered · the server did not confirm the stake and odds',
  'Bilhete em validação · o servidor confirma no próximo sync':
    'Ticket being validated · the server confirms on the next sync',
  '{n} bilhetes em validação · o servidor confirma no próximo sync':
    '{n} tickets being validated · the server confirms on the next sync',
  'A banca deste dispositivo difere da conta · escolhe em Conta qual fica':
    'This device’s bankroll differs from the account · choose in Account which stays',
  'Sem conta neste dispositivo': 'No account on this device',
  'Banca enviada para a conta': 'Bankroll sent to the account',
  'Backup da conta inválido': 'Invalid account backup',
  'Banca atualizada · {n} apostas': 'Bankroll updated · {n} bets',
  'Há duas versões desta banca': 'There are two versions of this bankroll',
  'Banca deste dispositivo guardada na conta': 'This device’s bankroll saved to the account',
  'A conta ainda não tem banca': 'The account has no bankroll yet',
  'Banca da conta aplicada · {n} apostas': 'Account bankroll applied · {n} bets',
  'Conta apagada · a banca fica neste dispositivo': 'Account deleted · the bankroll stays on this device',
  'Sessão terminada · a banca fica neste dispositivo': 'Session ended · the bankroll stays on this device',
  'Tudo sincronizado': 'All synced',
  'Sem ligação ao servidor': 'No connection to the server',
  'Sem sessão neste dispositivo': 'No session on this device',
  'O servidor recusou o pedido': 'The server refused the request',
  // Backup
  'Backup inválido: não é JSON': 'Invalid backup: not JSON',
  'Este ficheiro não é um backup da BetBet': 'This file is not a BetBet backup',
  'Backup criado por uma versão mais recente': 'Backup created by a newer version',
  'Banca inválida no backup': 'Invalid bankroll in the backup',
  'Progresso inválido no backup': 'Invalid progress in the backup',
  // Wallet errors
  'Um dos jogos já começou — remove essa seleção': 'One of the matches has already started — remove that selection',
  'Define um valor por aposta': 'Set a stake per bet',
  'Uma múltipla precisa de 2 seleções': 'A multiple needs 2 selections',
  'Seleções do mesmo jogo não podem combinar': 'Selections from the same match cannot be combined',
  'Pontos insuficientes': 'Not enough points',
  'Aposta não encontrada': 'Bet not found',
  // Format
  'a começar': 'starting now',
  'em {n} min': 'in {n} min',
  'em {h}h': 'in {h}h',
  'em {d}d': 'in {d}d',
  'ainda não correu': 'not run yet',
  'agora mesmo': 'just now',
  'há {n} min': '{n} min ago',
  'há {h} h': '{h} h ago',
  'há {h} h {m} min': '{h} h {m} min ago',
  'há {n} dia': '{n} day ago',
  'há {n} dias': '{n} days ago',
  // Native
  'Alertas de golos e jogos ativados.': 'Goal and match alerts enabled.',
  // Account / sheet leftovers
  'Fecho indisponível agora. Tenta outra vez.': 'Cash out unavailable right now. Try again.',
  'Múltipla · {n} seleções': 'Multiple · {n} selections',
  'Outro dispositivo escreveu entretanto': 'Another device wrote in the meantime',
  'calculadas a cada atualização a partir das expectativas do mercado pré-jogo (DraftKings via ESPN), do resultado atual e do tempo de jogo.':
    'calculated on every update from pre-match market expectations (DraftKings via ESPN), the current score and the match clock.',
  'e': 'and',
  'reais do mercado (DraftKings via ESPN). Dupla chance, ambas marcam, handicap e golos por equipa são derivados desses preços com um modelo de Poisson.':
    'are real market prices (DraftKings via ESPN). Double chance, both teams to score, handicap and team goals are derived from those prices with a Poisson model.',
  '{cause} · {n} pts devolvidos': '{cause} · {n} pts refunded',
  '{n} jogo': '{n} match',
  '{n} jogos': '{n} matches',
  '{rank}.º': '#{rank}',
  '{stake} pts a {odd}': '{stake} pts at {odd}',
  'odd {odd} · {stake} pts · potencial {potential}':
    'odd {odd} · {stake} pts · potential {potential}',
};
