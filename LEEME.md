# Stills: puesta en marcha

Todo se hace una sola vez, desde uno de los Mac.

## 1. Publicar la web
1. En GitHub, crea un repositorio público llamado `stills`.
2. Sube todos los archivos de esta carpeta (menos `extension-chrome`).
3. Settings > Pages > Deploy from a branch > `main` / root.
4. La app queda en https://mikel-ac.github.io/stills/ (en modo prueba hasta el paso 2).

## 2. Sincronización (Firebase)
1. En console.firebase.google.com, crea un proyecto nuevo, plan gratuito (Spark).
2. Authentication > Sign-in method > activa Google.
3. Authentication > Settings > Authorized domains > añade `mikel-ac.github.io`.
4. Firestore Database > crear base de datos (modo producción, región europea).
5. Firestore > Rules > pega el contenido de `firestore.rules` y publica.
6. Project settings > Your apps > Web > copia el objeto `firebaseConfig`.
7. En `config.js`, cambia `null` por ese objeto:

       export const firebaseConfig = { apiKey: "...", authDomain: "...", projectId: "...", appId: "..." };

   (O pásamelo y te devuelvo el archivo listo.)

Lo que hayas guardado en modo prueba no pasa a la nube.

## 3. Pixel
1. Abre la app en Chrome > menú > Instalar aplicación.
2. Entra con Google.
3. En Instagram, YouTube o X: Compartir > Stills. Si solo sale el menú propio de la red, toca "Más" o "Compartir en...".

Para añadir una captura: haz la captura, ábrela y compártela con Stills, o súbela desde la ficha.

## 4. Mac Studio y MacBook Pro (en los dos)
1. Abre la app en Chrome e instálala (icono de instalar en la barra de direcciones).
2. Extensión: `chrome://extensions` > activa "Modo de desarrollador" > "Cargar descomprimida" > elige la carpeta `extension-chrome`. No muevas ni borres esa carpeta después.
3. Fija el icono. Un clic (o Option+Shift+S) guarda la página con captura de lo que se ve.

Si publicas la app en otra dirección, cambia la URL en `extension-chrome/background.js` y `manifest.json`.
