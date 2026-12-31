// This container has no credentials and no route to the database. The
// renderer has no default route. Only HTTPS to registered reader hosts
// can leave its network. Resolve once and connect to the checked IP.
import { createServer } from "node:http";
import { lookup } from "node:dns/promises";
import { BlockList, connect } from "node:net";
import { SITES } from "../../src/sites/index.js";

const hosts = new Set(SITES.filter(site => site.kindleReader)
  .flatMap(site => [...site.kindleReader.hosts, site.kindleReader.apiHost].filter(Boolean)));
const excluded = new BlockList();
for (const [ip, mask] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 3]
]) excluded.addSubnet(ip, mask);
const proxy = createServer((_req, res) => res.writeHead(403).end());
proxy.on("connect", async (req, client, head) => {
  const host = req.url.slice(0, -4);
  const close = () => client.destroy();
  client.on("error", close).setTimeout(25000, close);
  if (!req.url.endsWith(":443") || !hosts.has(host)) return close();
  try {
    const { address } = await lookup(host, { family: 4 });
    if (excluded.check(address) || client.destroyed) return close();
    const upstream = connect(443, address, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      client.pipe(upstream).pipe(client);
    });
    upstream.on("error", close).on("close", close).setTimeout(25000, close);
    client.on("close", () => upstream.destroy());
  } catch {
    close();
  }
});
proxy.listen(3128, "0.0.0.0");
