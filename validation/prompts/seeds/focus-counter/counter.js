function count(items) {
  let n = 0;
  for (let i = 0; i <= items.length; i++) n += 1;
  return n;
}

module.exports = { count };
