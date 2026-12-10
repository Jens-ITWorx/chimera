# HTTPS via Nginx Proxy Manager

Chimera gebruikt op Unraid de bestaande Nginx Proxy Manager. De applicatie blijft intern bereikbaar op `<server-ip>:1221`; gebruikers openen uitsluitend de HTTPS-origin. Daardoor werkt System View in een browser-secure-context en blijven certificaatsleutels buiten de repository.

## Proxy Host

Maak in Nginx Proxy Manager een Proxy Host met:

- Domain Name: de gekozen Chimera-hostnaam
- Scheme: `http`
- Forward Hostname/IP: het LAN-adres van je server
- Forward Port: `1221`
- Websockets Support: aan
- Block Common Exploits: aan
- SSL Certificate: bestaand geldig certificaat of een nieuw Let's Encrypt-certificaat
- Force SSL en HTTP/2 Support: aan

Luistert Nginx Proxy Manager voor HTTPS op een andere poort dan 443, dan hoort die poort bij de publieke origin.

## Chimera-omgeving

Zet in `.env`:

```dotenv
CHIMERA_PUBLIC_ORIGIN=https://chimera.example.test:18443
CHIMERA_TRUST_PROXY=1
CHIMERA_COOKIE_SECURE=1
```

Voeg eventueel de host met poort ook expliciet toe aan `CHIMERA_ALLOWED_HOSTS`; `CHIMERA_PUBLIC_ORIGIN` doet dit al automatisch. Herbouw en herstart daarna de container.

Chimera gebruikt van `X-Forwarded-For` alleen de laatste hop, die de proxy zelf toevoegt; eerdere waarden komen van de client. Aanmelden is daarnaast per account begrensd. Zonder `CHIMERA_TRUSTED_PROXIES` vertrouwt Chimera forwardingheaders alleen van peers die een proxy in Docker kan hebben: loopback, 10.0.0.0/8, 172.16.0.0/12 en IPv6 unique-local. Een browser op een gewoon thuisnetwerk (192.168.0.0/16) kan zo zijn IP-adres of de HTTPS-vlag niet vervalsen. Gebruikt je LAN zelf 10.x of 172.16-31.x, of wil je het strakker, zet dan `CHIMERA_TRUSTED_PROXIES` op de peer-adressen van de proxy (kommagescheiden); dan geldt alleen die lijst.

## LAN-DNS

De gekozen hostnaam moet vanaf de browser naar het LAN-adres van je server verwijzen. Gebruik daarvoor bij voorkeur de lokale DNS-functie van de router/AdGuard/Pi-hole. Een hosts-file is alleen geschikt voor één testcomputer.

PS5-tools zoals Payload Manager, Garlic en ELF Arsenal bieden zelf alleen HTTP aan. Chimera voert hun API-acties server-side uit. Hun volledige WebUI wordt vanuit Chimera HTTPS bewust in een apart tabblad geopend om mixed-contentblokkades te voorkomen.
