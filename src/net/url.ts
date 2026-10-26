// Vérifie l'URL donnée par l'utilisateur avant tout lancement du navigateur.
export function validateAuditUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error('URL invalide');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Protocole refusé : ${url.protocol} (seuls http et https sont acceptés)`);
  }
  if (url.username || url.password) {
    throw new Error("URL refusée : elle contient un identifiant ou un mot de passe");
  }
  return url;
}
