function networkOverlay(subnet) {
  if (!subnet) return '';
  const match = /^10\.(\d{1,3})\.(\d{1,3})\.0\/24$/.exec(subnet);
  if (
    !match ||
    match.slice(1).some((n) => Number(n) > 255 || String(Number(n)) !== n)
  )
    throw new Error('PRIVATE_VALIDATION_SUBNET_REQUIRED');
  return `  runtime:\n    ipam:\n      config:\n        - subnet: ${subnet}\n`;
}
module.exports = { networkOverlay };
