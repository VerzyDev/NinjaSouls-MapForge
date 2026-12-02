use super::Materials;

#[derive(Clone)]
pub(crate) struct DoodadComposite {
	pub(crate) chance: i32,
	pub(crate) tiles: Vec<(i32, i32, i32, Vec<u16>)>,
}

pub type DoodadUnit = Vec<(i32, i32, i32, Vec<u16>)>;

#[derive(Clone, Default)]
pub(crate) struct DoodadAlternate {
	pub(crate) singles: Vec<(u16, i32)>,
	pub(crate) composites: Vec<DoodadComposite>,
}

#[derive(Clone)]
#[allow(dead_code)]
pub struct DoodadBrush {
	pub id: u32,
	pub name: String,
	pub(crate) alternates: Vec<DoodadAlternate>,
	pub(crate) thickness: (i32, i32),
	pub(crate) on_duplicate: bool,
}

impl Materials {
	fn doodad(&self, own: u32) -> Option<&DoodadBrush> {
		self.doodads.get(own.checked_sub(1).unwrap_or(u32::MAX) as usize)
	}

	pub fn doodad_brush_for(&self, server_id: u16) -> Option<u32> {
		self.server_to_doodad.get(&server_id).copied()
	}

	pub fn doodad_id_by_name(&self, name: &str) -> Option<u32> {
		if name.is_empty() {
			return None;
		}
		self.doodads.iter().find(|d| d.name == name).map(|d| d.id)
	}

	pub fn doodad_on_duplicate(&self, own: u32) -> bool {
		self.doodad(own).is_some_and(|d| d.on_duplicate)
	}

	pub fn doodad_density(&self, own: u32) -> f32 {
		let Some(d) = self.doodad(own) else {
			return 1.0;
		};
		let (low, ceil) = d.thickness;
		if ceil <= 0 {
			return 0.0;
		}
		low as f32 / ceil as f32
	}

	pub fn doodad_alternate_count(&self, own: u32) -> usize {
		self.doodad(own).map_or(0, |d| d.alternates.len())
	}

	pub fn doodad_units(&self, own: u32) -> Vec<DoodadUnit> {
		let Some(d) = self.doodad(own) else {
			return Vec::new();
		};
		let mut out: Vec<DoodadUnit> = Vec::new();
		for &(id, _) in d.alternates.iter().flat_map(|a| a.singles.iter()) {
			let unit = vec![(0, 0, 0, vec![id])];
			if !out.contains(&unit) {
				out.push(unit);
			}
		}
		for c in d.alternates.iter().flat_map(|a| a.composites.iter()) {
			if !out.contains(&c.tiles) {
				out.push(c.tiles.clone());
			}
		}
		out
	}

	fn doodad_alt(&self, own: u32, alternate: usize) -> Option<&DoodadAlternate> {
		let d = self.doodad(own)?;
		if d.alternates.is_empty() {
			return None;
		}
		Some(&d.alternates[alternate % d.alternates.len()])
	}

	pub fn doodad_variant_count(&self, own: u32, alternate: usize) -> usize {
		self.doodad_alt(own, alternate).map_or(0, |a| a.singles.len() + a.composites.len())
	}

	pub fn doodad_variant(&self, own: u32, alternate: usize, index: usize) -> Vec<(i32, i32, i32, u16)> {
		let Some(alt) = self.doodad_alt(own, alternate) else {
			return Vec::new();
		};
		let count = alt.singles.len() + alt.composites.len();
		if count == 0 {
			return Vec::new();
		}
		let index = index % count;
		if let Some(&(id, _)) = alt.singles.get(index) {
			return vec![(0, 0, 0, id)];
		}
		alt.composites[index - alt.singles.len()]
			.tiles
			.iter()
			.flat_map(|(dx, dy, dz, items)| items.iter().map(move |&id| (*dx, *dy, *dz, id)))
			.collect()
	}

	pub fn doodad_placement(&self, own: u32, seed: u32, alternate: usize) -> Vec<(i32, i32, i32, u16)> {
		let Some(alt) = self.doodad_alt(own, alternate) else {
			return Vec::new();
		};
		let chances: Vec<i32> = alt
			.singles
			.iter()
			.map(|(_, c)| *c)
			.chain(alt.composites.iter().map(|c| c.chance))
			.map(|c| c.max(0))
			.collect();
		let total: i32 = chances.iter().sum();
		if total <= 0 {
			return alt.singles.first().map(|&(id, _)| vec![(0, 0, 0, id)]).unwrap_or_default();
		}
		let mut roll = (seed % total as u32) as i32;
		for (index, chance) in chances.into_iter().enumerate() {
			if roll < chance {
				return self.doodad_variant(own, alternate, index);
			}
			roll -= chance;
		}
		Vec::new()
	}
}
