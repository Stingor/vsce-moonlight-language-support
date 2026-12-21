// La seule fonction de js-yaml que l'extension appelle. Une erreur de lecture
// est un `YAMLException` : `reason`, et `mark.line` compté à partir de 0.
declare module 'js-yaml' {
  // `json` : une clé répétée remplace la précédente au lieu d'être refusée.
  export function load (text: string, options?: { json?: boolean }): unknown
}
