/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
// Which allergen words fail to block their canonical allergen, via the real eval token + get_profile.
import { user } from './lib';
const words = ['moongfali','moongphali','mungfali','singdana','shengdana','doodh','dudh','makhan','malai','gehun','gehu','dairy-free','Dairy Free','lactose-free','PEANUTS','Peanut Butter','peanutbutter','tree-nuts','treenuts','Tree Nut','nuts','Nut','almonds','cashews','pistachios','walnuts','groundnuts','prawns','shrimps','crabs','eggs','egg whites','egg white','anda','ande','soyabean','soya beans','soy sauce','wheat flour','gluten free','casein','whey','milk protein','fish','Fish','sesame','mustard','coconut','मूंगफली','दूध','dairy products','milk products','peanut oil','arachis oil','kaju badam','dry fruits','dryfruits','mewa','meva','none','no','N/A','shellfish (prawns)','nuts (all)'];
for (const w of words) {
  const u = await user({ diet: 'nonveg', allergens: [w], city: 'Bengaluru' });
  const p = await u.call('get_profile');
  console.log(JSON.stringify(w).padEnd(22), JSON.stringify((p.data as any)?.allergens), JSON.stringify((p.data as any)?.custom_allergens));
  await u.s.close();
}
