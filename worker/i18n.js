/**
 * Server-side language for error replies and push notifications. Portuguese is
 * the source and the default; English is used only when the client asks for it
 * with the `x-betbet-lang` header or a stored subscription language.
 */

export function langOf(value) {
  const raw =
    typeof value === 'string'
      ? value
      : value?.headers?.get?.('x-betbet-lang') ?? value?.lang ?? '';
  return String(raw).toLowerCase().startsWith('en') ? 'en' : 'pt';
}

export const EN_ERRORS = {
  'A banca mudou entretanto; tenta outra vez': 'The bankroll changed in the meantime; try again',
  'Avisos não configurados': 'Notifications are not configured',
  'Ação não encontrada': 'Action not found',
  'Backup demasiado grande': 'Backup too large',
  'Banca demasiado grande': 'Bankroll too large',
  'Banca inválida': 'Invalid bankroll',
  'Base de dados indisponível': 'Database unavailable',
  'Campo inválido': 'Invalid field',
  'Demasiadas tentativas. Tenta mais tarde.': 'Too many attempts. Try again later.',
  'Devagar: demasiadas mensagens seguidas.': 'Slow down: too many messages in a row.',
  'Escreve o nickname para confirmar': 'Type your nickname to confirm',
  'Escreve uma mensagem': 'Write a message',
  'Esse nickname já está a ser usado': 'That nickname is already taken',
  'Este bilhete já não pode fechar': 'This ticket can no longer be cashed out',
  'Falta o bilhete': 'Missing ticket',
  'Falta o endpoint': 'Missing endpoint',
  'Falta o id': 'Missing id',
  'Falta o nickname': 'Missing nickname',
  'Fecho indisponível': 'Cash out unavailable',
  'Fecho indisponível agora. Tenta outra vez.': 'Cash out unavailable right now. Try again.',
  'Jogador não encontrado': 'Player not found',
  'Nickname inválido': 'Invalid nickname',
  'Nickname ou PIN errados': 'Wrong nickname or PIN',
  'Nickname: 3 a 16 letras, números, . _ -': 'Nickname: 3 to 16 letters, numbers, . _ -',
  'Nome: 2 a 24 letras': 'Name: 2 to 24 letters',
  'O jogador já não existe': 'The player no longer exists',
  'O jogo mudou. Pede um valor novo.': 'The match changed. Ask for a new value.',
  'O valor expirou. Pede um valor novo.': 'The value expired. Ask for a new value.',
  'Outro dispositivo escreveu entretanto': 'Another device wrote in the meantime',
  'PIN: 4 a 6 dígitos': 'PIN: 4 to 6 digits',
  'Pede um valor novo': 'Ask for a new value',
  'Pedido demasiado grande': 'Request too large',
  'Pedido inválido': 'Invalid request',
  'Revisão inválida': 'Invalid revision',
  'Rota desconhecida': 'Unknown route',
  'Sem autorização': 'Not authorised',
  'Sem preço para este jogo agora': 'No price for this match right now',
  'Sessão inválida': 'Invalid session',
  'Subscrição inválida': 'Invalid subscription',
  'Uma seleção já perdeu': 'A selection has already lost',
  'dia inválido': 'invalid day',
  'ids inválidos': 'invalid ids',
};

export function translateError(lang, message) {
  if (lang !== 'en' || typeof message !== 'string') return message;
  const max = message.match(/^Máximo (\d+) caracteres$/);
  if (max) return `Maximum ${max[1]} characters`;
  return EN_ERRORS[message] ?? message;
}

export const VOID_CAUSE_EN = {
  late: 'arrived after kick-off',
  placed: 'was placed as the match started',
  postponed: 'the match was postponed',
  missing: 'the match did not appear in the calendar',
  expired: 'the result did not arrive in time',
  removed: 'the competition left the list',
};

export function voidCauseText(lang, key, fallback) {
  if (lang === 'pt') return fallback;
  return (key && VOID_CAUSE_EN[key]) || 'the leg did not count';
}
