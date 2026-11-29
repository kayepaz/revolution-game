# Card file names (as in the 2001 config) and their original extensions.
names="gun knife grenade beaver canoe hockey dna life logic eulercard gausscard newtoncard fastfood fatman prison".split()
ext={n:('jpg' if n in ('dna','life','logic','eulercard','gausscard','newtoncard') else 'gif') for n in names}
