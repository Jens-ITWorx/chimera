# Chimera-containerfixture

`npm run test:container -- --image chimera:ci` gebruikt een lokaal image dat al gebouwd is. De runner legt de image-ID vast en gebruikt diezelfde ID voor alle containers. De runtime draait met `--network none` en zonder gepubliceerde poorten. HTTP-verzoeken komen van een Node-proces binnen dezelfde container.

De fixture maakt gelabelde tijdelijke volumes aan voor een lege database, een importmount en synthetische sleutels. De app start met de gedeclareerde read-only root, tmpfs, cap-drop en resourcegrenzen. Na een gewone herstart verschijnt een ingevoegd lokaal taakrecord als onderbroken. Het weglaten van de eerder toegestane importmount moet `attention` geven. De runner ruimt uitsluitend de eigen gelabelde containers en volumes op.
