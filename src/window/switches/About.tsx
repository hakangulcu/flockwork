// What Switches are, in the same words in Settings, on the page and in docs/chats-and-tasks.md.
export const HINT = 'Try finished branches together before anything is merged.';
export const ABOUT = [
  'Each ready branch gets a switch. What is on runs together as one product: look at it, switch off what you do not like, and merge the rest.',
  'It runs in a folder of its own. Until you merge, your main branch and the folders of the branches stay as they are.',
  'It suits a product that one command starts on this Mac and that you can look at, like a website. It does not suit one that runs only in the cloud.',
  'It takes back code, not data: what a branch changed in a database stays there when you switch it off. That can be the database you use every day.',
  '"Fits" means that git found no conflict. The product may still not work, so look before you merge.',
];
export const About = () => (
  <div className="mx-about">
    {ABOUT.map((x) => (
      <p key={x}>{x}</p>
    ))}
  </div>
);
