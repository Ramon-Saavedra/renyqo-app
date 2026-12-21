let cohort = 'infrastructure';
function clientServiceName(name) {
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(name))
    throw new Error('CLIENT_COHORT_REFUSED');
  return `client-${name}`;
}
function beginClientCohort(name) {
  clientServiceName(name);
  cohort = name;
}
function clientProxy() {
  return { server: `http://${clientServiceName(cohort)}:3128` };
}
module.exports = { clientServiceName, beginClientCohort, clientProxy };
