// Texte destiné au Terminal. Les noms d'événements, de bannières ou de champs viennent des sites
// audités : un site malveillant pourrait y glisser des séquences de contrôle (ex. \x1b[…) qui
// brouillent ou manipulent l'affichage du Terminal. On les remplace par « � ».
export function forTerminal(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '�');
}
