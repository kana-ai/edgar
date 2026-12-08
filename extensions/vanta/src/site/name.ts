/** A plain DNS name: two or more labels of letters, digits and hyphens, the last starting with a letter, so no IP address, port or path passes. */
const dnsName =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The IPv4 ranges that are not the public internet: this network, private, shared, loopback, link-local, protocol, benchmark, multicast and reserved. */
const localRanges: readonly (readonly [number, number])[] = [
  [0x00_00_00_00, 8],
  [0x0a_00_00_00, 8],
  [0x64_40_00_00, 10],
  [0x7f_00_00_00, 8],
  [0xa9_fe_00_00, 16],
  [0xac_10_00_00, 12],
  [0xc0_00_00_00, 24],
  [0xc0_a8_00_00, 16],
  [0xc6_12_00_00, 15],
  [0xe0_00_00_00, 3],
];

/**
 * Reads the host a failing resource names when it is a plain public DNS name, such as www.example.com: no IP address, port, path or localhost.
 * @param name The resource's name, as Vanta gives it.
 * @returns The host in lower case, or undefined when the name is not one.
 */
export function siteHost(name: string): string | undefined {
  const host = name.trim().toLowerCase().replace(/\.$/, '');
  return dnsName.test(host) && !host.endsWith('.localhost') ? host : undefined;
}

/**
 * Tells whether an IPv4 address is on the public internet, so a check may connect to it.
 * @param address The address in dotted form.
 * @returns False for a private, loopback, link-local or other local address, and for anything that is not an IPv4 address.
 */
export function publicAddress(address: string): boolean {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)) return false;
  const octets = address.split('.').map(Number);
  if (octets.some((octet) => octet > 255)) return false;
  const value = octets.reduce((total, octet) => total * 256 + octet, 0);
  return !localRanges.some(([start, bits]) => value >= start && value < start + 2 ** (32 - bits));
}
