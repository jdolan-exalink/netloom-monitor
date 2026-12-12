-- Device nodes are drawn compact (icon + name), like The Dude's map: the
-- default element size shrinks from 180x80 to 132x64, and the size the
-- importer used before (190x92) follows. Anything the operator resized by
-- hand is untouched.
alter table map_elements alter column width set default 132;
alter table map_elements alter column height set default 64;

update map_elements
   set width = 132, height = 64
 where kind = 'device'
   and ((width = 180 and height = 80) or (width = 190 and height = 92));
